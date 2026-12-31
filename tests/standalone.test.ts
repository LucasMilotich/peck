import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "vite";
import { expect, test } from "vitest";
import { makeStandaloneApp } from "../src/desktop/standalone";
import { paramsOf, urlIn } from "./helpers/built";
import { makeRepo, tempDir } from "./helpers/repo";

const run = promisify(execFile);

test.skipIf(process.platform !== "darwin")("the app to download works without Node or the package", async () => {
  const dir = await tempDir();
  const repo = await makeRepo();
  await repo.write("a.ts", "const a = 1;\n");
  await repo.commit("first");
  await repo.write("a.ts", "const a = 2;\n");
  const ui = join(dir, "ui");
  await build({ configFile: resolve("vite.config.ts"), logLevel: "error", build: { outDir: ui } });
  const app = join(dir, "Peck.app");
  await makeStandaloneApp(createRequire(import.meta.url)("electron") as unknown as string, ui, app, "1.2.3");

  await run("codesign", ["--verify", "--deep", app]);
  expect((await run("plutil", ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents/Info.plist")])).stdout.trim()).toBe("1.2.3");
  await stat(join(app, "Contents/Resources/LICENSES.chromium.html")); // it has to go with Electron
  const code = join(app, "Contents/Resources/app");
  expect(await readFile(join(code, "cli.js"), "utf8")).not.toContain(resolve("."));
  await mkdir(join(dir, "home"));
  const env = { PATH: "/usr/bin:/bin", HOME: join(dir, "home"), LOCAL_REVIEW_HOME: join(dir, "config"), ELECTRON_RUN_AS_NODE: "1" };
  const review = (...args: string[]) => run(join(app, "Contents/MacOS/Electron"), [join(code, "cli.js"), ...args], { cwd: repo.dir, env });
  try {
    const url = urlIn((await review("--no-open")).stdout);
    expect((await fetch(url)).status).toBe(200);
    const get = async (path: string) => (await fetch(new URL(`/api/wt/${paramsOf(url).get("wt")}${path}`, url), { headers: { "x-review-token": paramsOf(url).get("token")! } })).json() as Promise<any>;
    expect(await get("")).toMatchObject({ files: [{ path: "a.ts" }] });
    expect(JSON.stringify(await get("/file?path=a.ts"))).toMatch(/#[0-9a-f]{6}/i); // with the colors of the code
    await expect(review("install-app")).rejects.toMatchObject({ stderr: expect.stringContaining("already an app") });
  } finally {
    expect((await review("stop")).stdout).toContain("stopped");
    await repo.cleanup();
    await rm(dir, { recursive: true });
  }
}, 120_000);
