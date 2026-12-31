import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pickFolder } from "../src/server/folder-picker";
import { tempDir } from "./helpers/repo";

let dir: string;
/** Puts a fake dialog program in an otherwise empty PATH. */
async function fake(name: string, script: string) {
  await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, name), 0o755);
}
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir, "home"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("DISPLAY", ":0");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

test("macOS: returns the folder without the trailing slash", async () => {
  await fake("osascript", `echo "/Users/ana/mi código/"`);
  expect(await pickFolder("darwin")).toEqual({ status: "picked", path: "/Users/ana/mi código" });
});

test("macOS: tells cancelling apart from failing", async () => {
  await fake("osascript", `echo "execution error: El usuario ha cancelado. (-128)" >&2; exit 1`);
  expect(await pickFolder("darwin")).toEqual({ status: "cancelled" });
  await fake("osascript", `echo "execution error: no window server (-600)" >&2; exit 1`);
  expect(await pickFolder("darwin")).toEqual({ status: "unavailable" });
});

test("Linux: uses zenity, or kdialog when it is missing", async () => {
  await fake("kdialog", `echo /from/kdialog`);
  expect(await pickFolder("linux")).toEqual({ status: "picked", path: "/from/kdialog" });
  await fake("zenity", `echo /from/zenity`);
  expect(await pickFolder("linux")).toEqual({ status: "picked", path: "/from/zenity" });
  await fake("zenity", `exit 1`);
  expect(await pickFolder("linux")).toEqual({ status: "cancelled" });
});

test("Linux: unavailable without a dialog program or a screen", async () => {
  expect(await pickFolder("linux")).toEqual({ status: "unavailable" });
  await fake("zenity", `exit 1`);
  vi.stubEnv("DISPLAY", "");
  vi.stubEnv("WAYLAND_DISPLAY", "");
  expect(await pickFolder("linux")).toEqual({ status: "unavailable" });
});

test("asking twice shows a single dialog", async () => {
  await fake("zenity", `echo x >> "${dir}/count"; /bin/sleep 0.3; echo /a`);
  expect(await Promise.all([pickFolder("linux"), pickFolder("linux")])).toEqual([{ status: "picked", path: "/a" }, { status: "picked", path: "/a" }]);
  expect(await readFile(join(dir, "count"), "utf8")).toBe("x\n");
});
