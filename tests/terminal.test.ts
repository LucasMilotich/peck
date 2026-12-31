import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openTerminal } from "../src/server/terminal";
import { tempDir } from "./helpers/repo";

let dir: string;
let folder: string;
/** Puts a fake program in an otherwise empty PATH. It records its arguments and folder. */
async function fake(name: string, script = "") {
  await writeFile(join(dir, name), `#!/bin/sh\necho "${name} $* @ $PWD" >> "${dir}/calls"\n${script}\n`);
  await chmod(join(dir, name), 0o755);
}
const calls = async () => (await readFile(join(dir, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
beforeEach(async () => {
  dir = await tempDir();
  folder = join(dir, "mi repo");
  await mkdir(folder);
  vi.stubEnv("PATH", dir);
  vi.stubEnv("DISPLAY", ":0");
  vi.stubEnv("TERMINAL", "");
  vi.stubEnv("TERM_PROGRAM", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

test("macOS: opens the terminal the app was started from, or Terminal", async () => {
  await fake("open");
  vi.stubEnv("TERM_PROGRAM", "iTerm.app");
  await openTerminal(folder, "darwin");
  vi.stubEnv("TERM_PROGRAM", "vscode");
  await openTerminal(folder, "darwin");
  expect((await calls()).map((c) => c.split(" @ ")[0])).toEqual([`open -a iTerm ${folder}`, `open -a Terminal ${folder}`]);
});

test("macOS: falls back to Terminal, and says so when nothing opens", async () => {
  await fake("open", `[ "$2" = Terminal ]`);
  vi.stubEnv("TERM_PROGRAM", "ghostty");
  await openTerminal(folder, "darwin");
  expect(await calls()).toHaveLength(2);
  await fake("open", "exit 1");
  await expect(openTerminal(folder, "darwin")).rejects.toThrow(/could not open a terminal/i);
});

test("Linux: opens the first terminal available, in the folder", async () => {
  await expect(openTerminal(folder, "linux")).rejects.toThrow(/could not open a terminal/i);
  await fake("xterm");
  await openTerminal(folder, "linux");
  await expect.poll(calls).toEqual([`xterm  @ ${folder}`]);
  await fake("mine");
  vi.stubEnv("TERMINAL", "mine");
  await openTerminal(folder, "linux");
  await expect.poll(async () => (await calls())[1]).toBe(`mine  @ ${folder}`);
  vi.stubEnv("DISPLAY", "");
  vi.stubEnv("WAYLAND_DISPLAY", "");
  await expect(openTerminal(folder, "linux")).rejects.toThrow(/could not open a terminal/i);
});
