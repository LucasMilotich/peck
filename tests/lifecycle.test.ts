import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { currentWorktree } from "../src/core/worktrees";
import { buildCli, paramsOf, urlIn, type Built } from "./helpers/built";
import { makeRepo, tempDir, type TestRepo } from "./helpers/repo";

let dir: string;
let cli: Built;
let repo: TestRepo;
beforeEach(async () => {
  dir = await tempDir();
  cli = await buildCli(dir);
  repo = await makeRepo();
  await repo.commit("first");
});
afterEach(async () => {
  await cli.run(["stop"]);
  await repo.cleanup();
  await rm(dir, { recursive: true });
});

const state = async () => JSON.parse(await readFile(join(dir, "home/server.json"), "utf8")) as { port: number; pid: number };
async function get(url: URL, path: string) {
  const res = await fetch(new URL(path, url), { headers: { "x-review-token": paramsOf(url).get("token")! } });
  return res.json() as Promise<any>;
}

test("opens on the current worktree and adds its project", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat", "../linked");
  const linked = join(repo.dir, "../linked");
  const { code, out } = await cli.run(["--no-open"], { cwd: linked });
  expect(code).toBe(0);
  const url = urlIn(out);
  expect(paramsOf(url).get("wt")).toBe((await currentWorktree(linked)).worktree.id);
  expect(await get(url, "/api/projects")).toMatchObject([{ name: "repo", worktrees: [{ branch: "main" }, { branch: "feat" }] }]);
});

test("opens outside a repo without choosing a worktree", async () => {
  const { code, out } = await cli.run(["--no-open"]);
  expect(code).toBe(0);
  expect(paramsOf(urlIn(out)).get("wt")).toBeNull();
});

test("simultaneous launches share one server", async () => {
  const runs = await Promise.all([1, 2, 3].map(() => cli.run(["--no-open"])));
  expect(runs.map((r) => r.err)).toEqual(["", "", ""]);
  expect(new Set(runs.map((r) => urlIn(r.out).port)).size).toBe(1);
  expect((await get(urlIn(runs[0]!.out), "/api/health")).pid).toBe((await state()).pid);
});

test("uses another port when the usual one is taken", async () => {
  let blocker = createServer();
  let url: URL;
  for (;;) {
    const ours = await new Promise<boolean>((r) => blocker.once("listening", () => r(true)).once("error", () => r(false)).listen(7357, "127.0.0.1"));
    url = urlIn((await cli.run(["--no-open"])).out);
    if (ours || url.port !== "7357") break;
    // Something else had the port, like another test, and left it before the app looked.
    await cli.run(["stop"]);
    blocker = createServer();
  }
  expect(url.port).not.toBe("7357");
  expect(await get(url, "/api/health")).toHaveProperty("version");
  blocker.close();
});

test("ignores a stale server.json and never kills its pid", async () => {
  const bystander = spawn("sleep", ["30"]);
  await mkdir(join(dir, "home"), { recursive: true });
  await writeFile(join(dir, "home/server.json"), JSON.stringify({ port: 1, pid: bystander.pid }));
  expect((await cli.run(["stop"])).out).toContain("not open");
  await writeFile(join(dir, "home/server.json"), JSON.stringify({ port: 1, pid: bystander.pid }));
  expect(await get(urlIn((await cli.run(["--no-open"])).out), "/api/health")).toHaveProperty("version");
  expect(bystander.exitCode ?? bystander.signalCode).toBeNull();
  bystander.kill();
});

test("restarts after the app was updated", async () => {
  await cli.run(["--no-open"]);
  const before = (await state()).pid;
  await cli.run(["--no-open"]);
  expect((await state()).pid).toBe(before);
  await utimes(cli.bin, new Date(), new Date(Date.now() + 60_000));
  expect((await cli.run(["--no-open"])).code).toBe(0);
  expect((await state()).pid).not.toBe(before);
});

test("stop shuts the server down", async () => {
  const url = urlIn((await cli.run(["--no-open"])).out);
  expect((await cli.run(["stop"])).out).toContain("stopped");
  await expect(fetch(url)).rejects.toThrow();
  expect((await cli.run(["stop"])).out).toContain("not open");
});

test("opens the browser, and survives not having one", async () => {
  const fake = join(dir, "fakebin");
  await mkdir(fake);
  for (const name of ["open", "xdg-open"]) {
    await writeFile(join(fake, name), `#!/bin/sh\necho "$1" > "${dir}/opened"\n`);
    await chmod(join(fake, name), 0o755);
  }
  const { out } = await cli.run([], { env: { PATH: `${fake}:${process.env.PATH}` } });
  await expect.poll(() => readFile(join(dir, "opened"), "utf8").catch(() => "")).toBe(`${urlIn(out).href}\n`);
  const gitOnly = join(dir, "gitonly");
  await mkdir(gitOnly);
  await writeFile(join(gitOnly, "git"), `#!/bin/sh\nPATH="${process.env.PATH}" exec git "$@"\n`);
  await chmod(join(gitOnly, "git"), 0o755);
  expect(await cli.run([], { env: { PATH: gitOnly } })).toMatchObject({ code: 0, err: "" });
});

test("waits for a busy server instead of starting another one", async () => {
  await cli.run(["--no-open"]);
  const { pid } = await state();
  process.kill(pid, "SIGSTOP");
  const second = cli.run(["--no-open"]);
  await new Promise((r) => setTimeout(r, 3_000));
  process.kill(pid, "SIGCONT");
  expect((await second).code).toBe(0);
  expect((await state()).pid).toBe(pid);
});
