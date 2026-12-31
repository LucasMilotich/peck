import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { build } from "vite";
import { ReviewStore } from "../../src/core/reviews";
import { currentWorktree } from "../../src/core/worktrees";
import { buildCli, type Built } from "../helpers/built";
import { makeRepo, tempDir, type TestRepo } from "../helpers/repo";
import { startScreen } from "../helpers/screen";

const electron = createRequire(import.meta.url)("electron") as unknown as string;
const SLOW = { timeout: 15_000 };
let dir: string;
let cli: Built;
let repo: TestRepo;
let screen: Awaited<ReturnType<typeof startScreen>>;
let env: Record<string, string>;
const apps: ElectronApplication[] = [];

beforeAll(async () => {
  screen = await startScreen();
  dir = await tempDir();
  cli = await buildCli(dir);
  await build({ configFile: resolve("vite.config.ts"), logLevel: "error", build: { outDir: join(dir, "ui"), emptyOutDir: true } });
  await symlink(resolve("node_modules"), join(dir, "node_modules"));
});
afterAll(async () => {
  screen.stop();
  await rm(dir, { recursive: true });
});
beforeEach(async () => {
  repo = await makeRepo();
  await repo.write("a.ts", "const a = 1;\n");
  await repo.commit("first");
  await repo.write("a.ts", "const a = 2;\n");
  env = { ...(process.env as Record<string, string>), DISPLAY: screen.display, LOCAL_REVIEW_HOME: join(repo.dir, "../home") };
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close().catch(() => {})));
  await cli.run(["stop"], { env });
  await repo.cleanup();
});

const args = () => [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), join(dir, "desktop.cjs")];
async function open(cwd: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({ executablePath: electron, args: args(), cwd, env, timeout: 15_000 });
  apps.push(app);
  return { app, page: await app.firstWindow() };
}
/** What happens when the app is opened again while it is open. */
const openAgain = (cwd: string) =>
  new Promise<number | null>((done) => spawn(electron, args(), { cwd, env, stdio: "ignore" }).once("exit", done));
const serverIsUp = async () => {
  const state = JSON.parse(await readFile(join(env.LOCAL_REVIEW_HOME!, "server.json"), "utf8").catch(() => "null"));
  return !!state && (await fetch(`http://127.0.0.1:${state.port}/`).then(() => true, () => false));
};

test("opens in its own window on the current worktree, and moves to another one", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat", "../linked");
  await repo.write("../linked/other.ts", "const other = 1;\n");
  const { app, page } = await open(repo.dir);
  await page.getByRole("heading", { name: "main" }).waitFor(SLOW);
  await page.locator('section[data-path="a.ts"]').getByText("const").first().waitFor(SLOW);
  expect(await page.title()).toBe("Peck");
  await page.getByRole("img", { name: "Peck" }).waitFor(SLOW);
  expect(await page.getByRole("img", { name: "Peck" }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  expect(page.url()).not.toContain("token");
  expect(await openAgain(join(repo.dir, "../linked"))).toBe(0);
  await page.locator('section[data-path="other.ts"]').waitFor(SLOW);
  expect(app.windows()).toHaveLength(1);
});

test("opened from the dock, outside any repo, it shows the projects already added", async () => {
  await cli.run(["--no-open"], { cwd: repo.dir, env });
  await cli.run(["stop"], { env });
  const { page } = await open("/");
  await page.locator('section[data-path="a.ts"]').waitFor(SLOW);
});

test("closing right after writing keeps the draft, and stops the server", async () => {
  const { app, page } = await open(repo.dir);
  await page.getByRole("button", { name: "Comment on line 1", exact: true }).click(SLOW);
  await page.getByRole("textbox").fill("half written");
  const closed = app.waitForEvent("close", SLOW);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await closed;
  const { repo: r, worktree } = await currentWorktree(repo.dir);
  expect((await new ReviewStore(r, worktree).load()).drafts).toMatchObject([{ body: "half written" }]);
  expect(await serverIsUp()).toBe(false);
});

test("asks before closing when there is text that could not be saved", async () => {
  const { app, page } = await open(repo.dir);
  await page.getByRole("button", { name: "Comment on line 1", exact: true }).click(SLOW);
  await page.route("**/drafts", (r) => r.abort());
  await page.getByRole("textbox").fill("not saved");
  await page.getByText("Not saved yet").waitFor(SLOW);
  page.on("dialog", () => {}); // the app answers it, not Playwright
  await app.evaluate(({ dialog }) => {
    (globalThis as any).asked = 0;
    dialog.showMessageBoxSync = (() => ((globalThis as any).asked++, 0)) as typeof dialog.showMessageBoxSync;
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => app.evaluate(() => (globalThis as any).asked)).toBe(1);
  expect(await page.getByRole("textbox").inputValue()).toBe("not saved");
  await app.evaluate(({ dialog }) => void (dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync));
});

test("can be closed while it is still loading", async () => {
  const { app } = await open(repo.dir);
  const closed = app.waitForEvent("close", SLOW);
  await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    void window!.loadURL(window!.webContents.getURL()).catch(() => {});
    window!.close();
  });
  await closed;
});

test("keeps the size of the window", async () => {
  const first = await open(repo.dir);
  await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 600));
  await first.app.close();
  const { app } = await open(repo.dir);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([900, 600]);
});

/** Makes the command use a wrapper of Electron, and records what it would open in the browser. */
async function fakes(electronScript: string) {
  const bin = join(repo.dir, "../bin");
  await mkdir(bin);
  for (const [name, script] of [["electron", electronScript], ["xdg-open", `echo "$1" >> "${bin}/opened"`], ["open", `echo "$1" >> "${bin}/opened"`]] as const) {
    await writeFile(join(bin, name), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, name), 0o755);
  }
  Object.assign(env, { ELECTRON_OVERRIDE_DIST_PATH: bin, PATH: `${bin}:${env.PATH}` });
  return () => readFile(join(bin, "opened"), "utf8").catch(() => "");
}

test.skipIf(process.platform !== "linux")("the review command opens the window, or the browser if it cannot", async () => {
  const opened = await fakes(`echo $$ > "$(dirname "$0")/pid"; exec "${electron}" ${args()[0] === "--no-sandbox" ? "--no-sandbox" : ""} "$@"`);
  const result = await cli.run([], { cwd: repo.dir, env });
  expect(result).toMatchObject({ code: 0, err: "" });
  expect(result.out).not.toContain("token");
  expect(await serverIsUp()).toBe(true);
  expect(await opened()).toBe("");
  process.kill(Number(await readFile(join(repo.dir, "../bin/pid"), "utf8")));
  await expect.poll(serverIsUp, SLOW).toBe(false);

  await writeFile(join(repo.dir, "../bin/electron"), "#!/bin/sh\nexit 1\n");
  const fallback = await cli.run([], { cwd: repo.dir, env });
  expect(fallback.code).toBe(0);
  expect(fallback.out).toContain("http://127.0.0.1");
  await expect.poll(opened).toContain("#token=");
});

test("--browser opens the browser as before", async () => {
  const opened = await fakes("exit 1");
  expect(await cli.run(["--browser"], { cwd: repo.dir, env })).toMatchObject({ code: 0, err: "" });
  await expect.poll(opened).toContain("#token=");
});
