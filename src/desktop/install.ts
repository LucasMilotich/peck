import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { APP_NAME, macApp } from "./launch";

const run = promisify(execFile);

/** Adds the app to the applications of the system. Returns where it was put. `dist` has the built app. */
export async function installApp(electron: string, dist: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  return platform === "darwin" ? installMacApp(electron, dist) : installDesktopEntry(electron, dist);
}

/** Made here instead of downloaded, so macOS does not block it for coming from an unknown developer. */
async function installMacApp(electron: string, dist: string): Promise<string> {
  const app = macApp();
  await makeMacApp(electron, join(dist, "icon.icns"), app, async (code) => {
    await mkdir(code);
    await writeFile(join(code, "package.json"), JSON.stringify({ name: "local-review", main: "main.cjs" }));
    await writeFile(join(code, "main.cjs"), loader(join(dist, "desktop.cjs")));
  });
  await removeOldApp();
  return app;
}

/** A copy of Electron with our name, icon and code. `addCode` creates the folder of the code. */
export async function makeMacApp(electron: string, icon: string, app: string, addCode: (code: string, resources: string) => Promise<void>, version?: string): Promise<void> {
  const draft = join(dirname(app), `.${APP_NAME}.${process.pid}.app`);
  await mkdir(dirname(app), { recursive: true });
  try {
    await cp(resolve(electron, "../../.."), draft, { recursive: true, verbatimSymlinks: true });
    const contents = join(draft, "Contents");
    const resources = join(contents, "Resources");
    const names = { CFBundleName: APP_NAME, CFBundleDisplayName: APP_NAME, CFBundleIdentifier: "local.review.desktop", CFBundleIconFile: "icon.icns", ...(version && { CFBundleShortVersionString: version, CFBundleVersion: version }) };
    for (const [key, value] of Object.entries(names)) await run("plutil", ["-replace", key, "-string", value, join(contents, "Info.plist")]);
    await cp(icon, join(resources, "icon.icns"));
    await rm(join(resources, "default_app.asar"), { force: true });
    await addCode(join(resources, "app"), resources);
    await run("codesign", ["--force", "--deep", "--sign", "-", draft]); // its contents changed: without this it does not open
    await rm(app, { recursive: true, force: true });
    await rename(draft, app);
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
}

/** Until 0.6 the app had another name. */
export async function removeOldApp(): Promise<void> {
  const old = join(homedir(), "Applications/Local Review.app");
  const manifest = await readFile(join(old, "Contents/Resources/app/package.json"), "utf8").catch(() => "");
  if (manifest.includes('"local-review"')) await rm(old, { recursive: true, force: true });
}

/** The app runs the code of the installed package, so updating the package updates the app. */
const loader = (main: string) => `const { existsSync } = require("node:fs");
const main = ${JSON.stringify(main)};
if (existsSync(main)) require(main);
else {
  const { app, dialog } = require("electron");
  dialog.showErrorBox("${APP_NAME} is not where it was", "Install it again with npm, and then run: review install-app");
  app.exit(1);
}
`;

async function installDesktopEntry(electron: string, dist: string): Promise<string> {
  const folder = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "applications");
  const file = join(folder, "local-review.desktop");
  const quote = (arg: string) => `"${arg.replace(/["`$\\]/g, "\\\\$&").replaceAll("%", "%%")}"`;
  await mkdir(folder, { recursive: true });
  await writeFile(file, `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=Review your git changes before you push
Exec=${quote(electron)} ${quote(join(dist, "desktop.cjs"))}
Icon=${join(dist, "icon.png")}
StartupWMClass=local-review
Categories=Development;
`);
  return file;
}
