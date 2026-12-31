import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installApp } from "../src/desktop/install";
import { tempDir } from "./helpers/repo";

let dir: string;
let dist: string;
beforeEach(async () => {
  dir = await tempDir();
  dist = join(dir, 'my "dist"');
  await mkdir(dist);
  for (const f of ["desktop.cjs", "icon.png", "icon.icns"]) await writeFile(join(dist, f), f);
  vi.stubEnv("HOME", join(dir, "home"));
  vi.stubEnv("XDG_DATA_HOME", "");
  vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

test("Linux: adds an entry to the applications menu", async () => {
  const path = await installApp("/opt/ele ctron/electron", dist, "linux");
  expect(path).toBe(join(dir, "home/.local/share/applications/local-review.desktop"));
  const entry = await readFile(path, "utf8");
  expect(entry).toContain(`Exec="/opt/ele ctron/electron" "${dir}/my \\\\"dist\\\\"/desktop.cjs"\n`);
  expect(entry).toContain(`Icon=${dist}/icon.png\n`);
  expect(entry).toContain("Name=Local Review\n");
});

test("macOS: makes an app with its own name and icon, and replaces it when repeated", async () => {
  const contents = join(dir, "Electron.app/Contents");
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await mkdir(join(contents, "Resources"));
  await writeFile(join(contents, "MacOS/Electron"), "binary");
  await writeFile(join(contents, "Resources/default_app.asar"), "default");
  await writeFile(join(contents, "Info.plist"), "plist");
  await mkdir(join(dir, "bin"));
  for (const name of ["plutil", "codesign"]) {
    await writeFile(join(dir, "bin", name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n`);
    await chmod(join(dir, "bin", name), 0o755);
  }
  for (let i = 0; i < 2; i++) {
    const app = await installApp(join(contents, "MacOS/Electron"), dist, "darwin");
    expect(app).toBe(join(dir, "home/Applications/Local Review.app"));
    expect(await readFile(join(app, "Contents/MacOS/Electron"), "utf8")).toBe("binary");
    expect(await readFile(join(app, "Contents/Resources/icon.icns"), "utf8")).toBe("icon.icns");
    expect(JSON.parse(await readFile(join(app, "Contents/Resources/app/package.json"), "utf8"))).toMatchObject({ main: "main.cjs" });
    expect(await readFile(join(app, "Contents/Resources/app/main.cjs"), "utf8")).toContain(JSON.stringify(join(dist, "desktop.cjs")));
    await expect(stat(join(app, "Contents/Resources/default_app.asar"))).rejects.toThrow();
  }
  const calls = await readFile(join(dir, "calls"), "utf8");
  expect(calls).toContain("plutil -replace CFBundleName -string Local Review");
  expect(calls.trimEnd().split("\n").at(-1)).toMatch(/^codesign --force --deep --sign - /);
});
