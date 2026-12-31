import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installCommand } from "../src/desktop/command";
import { askShellForPath } from "../src/desktop/launch";
import { tempDir } from "./helpers/repo";

const run = promisify(execFile);
let dir: string;
let bin: string;
let program: string;
beforeEach(async () => {
  dir = await tempDir();
  bin = join(dir, "bin");
  program = join(dir, "it's Peck");
  await mkdir(bin);
  await script(program, 'echo "$ELECTRON_RUN_AS_NODE" "$@"');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

async function script(path: string, body: string) {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

test("the command runs the app as Node, with the arguments as they are", async () => {
  const where = await installCommand(program, "/x/cli.js", { path: `/usr/bin:${bin}`, folders: [join(dir, "missing"), bin] });
  expect(where).toEqual([join(bin, "peck"), join(bin, "review")]);
  expect((await run(join(bin, "review"), ["reply", "a  b", "$HOME"])).stdout).toBe("1 /x/cli.js reply a  b $HOME\n");
  await installCommand(program, "/y/cli.js", { path: bin, folders: [bin] }); // again, from another place
  expect((await run(join(bin, "peck"), [])).stdout).toBe("1 /y/cli.js\n");
});

test("the command says so when the app is no longer there", async () => {
  await installCommand(program, "/x/cli.js", { path: bin, folders: [bin] });
  await rm(program);
  await expect(run(join(bin, "review"), [])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("Peck is not where it was") });
});

test("leaves alone the commands of others with the same name", async () => {
  await script(join(bin, "review"), "echo mine");
  await script(join(dir, "other"), "echo linked");
  await symlink(join(dir, "other"), join(bin, "peck"));
  await expect(installCommand(program, "/x/cli.js", { path: bin, folders: [bin] })).rejects.toThrow("already");
  await rm(join(bin, "peck"));
  expect(await installCommand(program, "/x/cli.js", { path: bin, folders: [bin] })).toEqual([join(bin, "peck")]);
  expect((await run(join(bin, "review"), [])).stdout).toBe("mine\n");
});

test("asks for permission when no folder can be written", async () => {
  await script(join(dir, "osascript"), `printf '%s\\n' "$@" > "${dir}/asked"`);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  await installCommand(program, "/x/cli.js", { path: "/usr/bin", folders: [bin] }); // it is not in the PATH: it would not be found
  expect(await readdir(bin)).toEqual([]);
  expect(await readFile(join(dir, "asked"), "utf8")).toContain("with administrator privileges");
});

test("gets the PATH that the terminal of the user has", async () => {
  await script(join(dir, "shell"), 'echo "Welcome!"; PATH="/from/profile:/usr/bin"; export PATH; shift; eval "$1"');
  expect(await askShellForPath(join(dir, "shell"))).toBe("/from/profile:/usr/bin");
  await script(join(dir, "broken"), "exit 1");
  expect(await askShellForPath(join(dir, "broken"))).toBeNull();
});
