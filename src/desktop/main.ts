import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, type Rectangle, session } from "electron";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configDir } from "../core/config";
import { installCommand } from "./command";
import { APP_NAME, askShellForPath, recallTerminal } from "./launch";

/** Time for the page to finish saving what was being written when it closed. */
const SAVING_MS = 500;
const CLI = join(__dirname, "cli.js");
/** Everything is inside the app, that was downloaded. */
const standalone = __dirname.startsWith(process.resourcesPath);

app.setName(APP_NAME);
// Linux pairs the window with the entry of the applications menu, and its icon, by this name.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("class", "local-review");
  app.setDesktopName("local-review.desktop");
}
app.setPath("userData", join(configDir(), "desktop"));

let window: BrowserWindow | null = null;
/** Folder that the user asked to open while the app was closing. */
let reopen: string | null = null;
let closing = false;
/** The window was asked to close. The page can still refuse. */
let leaving = false;
let queue = Promise.resolve();

if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on("second-instance", (_event, _argv, cwd) => {
    if (closing) reopen = cwd;
    else open(cwd);
  });
  app.on("window-all-closed", () => void close());
  app.on("before-quit", (event) => {
    if (closing) return;
    event.preventDefault();
    if (window) window.close(); // the page can still ask to stay
    else void close();
  });
  void app.whenReady().then(() => {
    // Outside macOS, the spell checker downloads its dictionaries: nothing here should go to the internet.
    if (process.platform !== "darwin") session.defaultSession.setSpellCheckerLanguages([]);
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
    open(process.cwd());
  });
}

function open(cwd: string): void {
  queue = queue.then(() => show(cwd)).catch((e: Error) => {
    dialog.showErrorBox(`${APP_NAME} could not open`, e.message);
    if (!window) app.exit(1);
  });
}

async function show(cwd: string): Promise<void> {
  const url = (await review(["--no-open"], cwd)).match(/http:\S+/)![0];
  window ??= createWindow();
  const shown = window;
  try {
    await shown.loadURL(url);
  } catch (e) {
    if (leaving || shown.isDestroyed()) return; // closed while it was loading
    if ((e as { code?: string }).code !== "ERR_ABORTED") throw e; // the page moved on by itself
  }
  if (leaving || shown.isDestroyed()) return;
  if (shown.isMinimized()) shown.restore();
  shown.show();
  shown.focus();
  if (process.connected) process.send!("open"); // the command that started the app is waiting
}

let shellPath: Promise<string | null> | undefined;

/** What the terminal has, even if the command was never run in one. */
async function terminal(): Promise<NodeJS.ProcessEnv> {
  const env = await recallTerminal();
  if (env.PATH || process.platform !== "darwin") return env;
  const path = await (shellPath ??= askShellForPath());
  return path ? { ...env, PATH: path } : env;
}

async function addCommand(): Promise<void> {
  try {
    if (!app.isInApplicationsFolder()) throw new Error(`First move ${APP_NAME} to your Applications folder, and open it from there.`);
    const added = await installCommand(process.execPath, CLI, { path: (await askShellForPath()) ?? process.env.PATH ?? "" });
    await dialog.showMessageBox({ message: "The command is ready", detail: `Now you, and your LLM, can use it in the terminal:\n${added.join("\n")}` });
  } catch (e) {
    dialog.showErrorBox("The command could not be added", (e as Error).message);
  }
}

/** Runs the review command with the Node that comes inside Electron. */
async function review(args: string[], cwd: string): Promise<string> {
  const env = { ...process.env, ...(await terminal()), ELECTRON_RUN_AS_NODE: "1" };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { cwd, env }, (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)));
  });
}

async function close(): Promise<void> {
  if (closing) return;
  closing = true;
  await sleep(SAVING_MS);
  if (reopen === null) await review(["stop"], configDir()).catch(() => {});
  if (reopen === null) return app.exit(0);
  const cwd = reopen;
  reopen = null;
  closing = false;
  open(cwd);
}

const boundsFile = () => join(app.getPath("userData"), "window.json");

function savedBounds(): Partial<Rectangle> {
  try {
    return JSON.parse(readFileSync(boundsFile(), "utf8")) as Rectangle;
  } catch {
    return { width: 1400, height: 900 };
  }
}

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    ...savedBounds(),
    minWidth: 700,
    minHeight: 400,
    show: false,
    title: APP_NAME,
    icon: join(__dirname, "icon.png"),
    webPreferences: { sandbox: true, spellcheck: process.platform === "darwin" },
  });
  const { webContents } = created;
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  webContents.on("will-navigate", (event) => {
    if (new URL(event.url).hostname !== "127.0.0.1") event.preventDefault();
  });
  webContents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(created, {
      type: "warning",
      message: "Some text could not be saved",
      detail: "If you leave now, what you wrote last is lost.",
      buttons: ["Stay", "Leave anyway"],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) event.preventDefault(); // prevents the page from preventing it
    else leaving = false;
  });
  created.on("close", () => {
    leaving = true;
    writeFileSync(boundsFile(), JSON.stringify(created.getNormalBounds()));
  });
  created.on("closed", () => {
    window = null;
    leaving = false;
  });
  return created;
}

/** The usual one of macOS, with one more entry. */
const appMenu = (): MenuItemConstructorOptions => ({
  label: APP_NAME,
  submenu: [
    { role: "about" },
    { type: "separator" },
    { label: "Install the Terminal Command…", click: () => void addCommand() },
    { type: "separator" },
    { role: "services" },
    { type: "separator" },
    { role: "hide" },
    { role: "hideOthers" },
    { role: "unhide" },
    { type: "separator" },
    { role: "quit" },
  ],
});

function menu(): MenuItemConstructorOptions[] {
  return [
    ...(process.platform === "darwin" ? [standalone ? appMenu() : { role: "appMenu" as const }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
}
