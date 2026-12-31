import { execFile, spawn } from "node:child_process";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CorruptFileError, readJson, updateJson } from "../src/core/json-store";
import { tempDir } from "./helpers/repo";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await tempDir();
  file = join(dir, "deep/data.json");
});
afterEach(() => rm(dir, { recursive: true }));

test("a missing file reads as the fallback", async () => {
  expect(await readJson(file, { n: 7 })).toEqual({ n: 7 });
});

test("concurrent updates from several processes are all kept", async () => {
  const script = join(dir, "increment.mjs");
  await build({ entryPoints: ["tests/helpers/increment.ts"], bundle: true, platform: "node", format: "esm", outfile: script });
  const run = () => promisify(execFile)(process.execPath, [script, file, "20"]);
  await Promise.all([run(), run(), run(), run()]);
  expect(await readJson(file, { n: 0 })).toEqual({ n: 80 });
  expect(await readdir(join(dir, "deep"))).toEqual(["data.json"]);
});

test("never overwrites a corrupt file", async () => {
  await updateJson(file, { n: 0 }, (v) => v);
  await writeFile(file, "{oops");
  const attempt = updateJson(file, { n: 0 }, () => ({ n: 1 }));
  await expect(attempt).rejects.toBeInstanceOf(CorruptFileError);
  await expect(attempt).rejects.toThrow(file);
  expect(await readFile(file, "utf8")).toBe("{oops");
});

test("recovers the lock of a dead process", async () => {
  await updateJson(file, { n: 0 }, (v) => v);
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => child.on("exit", r));
  await writeFile(`${file}.lock`, String(child.pid));
  expect(await updateJson(file, { n: 0 }, () => ({ n: 1 }))).toEqual({ n: 1 });
});

test("gives up with a clear message when a live process holds the lock", async () => {
  await updateJson(file, { n: 0 }, (v) => v);
  await writeFile(`${file}.lock`, String(process.ppid));
  const started = Date.now();
  await expect(updateJson(file, { n: 0 }, () => ({ n: 1 }))).rejects.toThrow(/in use.*\.lock/s);
  expect(Date.now() - started).toBeGreaterThan(4500);
});
