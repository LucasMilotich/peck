import { execFile } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, test } from "vitest";
import { main } from "../src/cli";
import { makeAnchor } from "../src/core/anchor";
import { ReviewStore } from "../src/core/reviews";
import { currentWorktree } from "../src/core/worktrees";
import { makeRepo, tempDir, type TestRepo } from "./helpers/repo";

let repo: TestRepo;
const code = ["function f() {", "  const x = load()", "  return x", "}"];

async function run(args: string[], { cwd = repo.dir, stdin = "" } = {}) {
  let out = "";
  let err = "";
  const status = await main(args, { cwd, stdin: Readable.from([stdin]), out: (s) => (out += s), err: (s) => (err += s) });
  return { status, out, err };
}
async function store(dir = repo.dir) {
  const { repo: r, worktree } = await currentWorktree(dir);
  return new ReviewStore(r, worktree);
}

beforeEach(async () => {
  repo = await makeRepo();
  await repo.write("src/api.ts", code.join("\n") + "\n");
  await repo.commit("first");
});
afterEach(() => repo.cleanup());

test("prints open comments with their current line, code and thread", async () => {
  const s = await store();
  const c = await s.addComment(makeAnchor("src/api.ts", "new", 2, 3, code), "falta manejar el error\ny loguearlo");
  await s.reply(c.id, "llm", "listo, agregué el catch");
  await repo.write("src/api.ts", ["// new", ...code].join("\n"));
  expect(await run(["comments"])).toEqual({
    status: 0,
    err: "",
    out: `[${c.id}] src/api.ts:3-4
>   const x = load()
>   return x
user: falta manejar el error
  y loguearlo
llm: listo, agregué el catch
`,
  });
});

test("marks outdated, old side and resolved comments", async () => {
  const s = await store();
  await s.addComment(makeAnchor("src/api.ts", "old", 2, 2, code), "a");
  await s.addComment(makeAnchor("src/api.ts", "new", 3, 3, code), "b");
  const done = await s.addComment(makeAnchor("src/api.ts", "new", 1, 1, code), "c");
  await s.setStatus(done.id, "resolved");
  await repo.write("src/api.ts", code.with(2, "  return x + 1").join("\n"));
  const { out } = await run(["comments"]);
  expect(out).toContain("src/api.ts:2 (old side)\n");
  expect(out).toContain("src/api.ts:3 (outdated)\n");
  expect(out).not.toContain("user: c");
  expect((await run(["comments", "--all"])).out).toContain("src/api.ts:1 (resolved)\n");
});

test("says so when there are no open comments", async () => {
  expect((await run(["comments"])).out).toBe("No open comments.\n");
});

test("prints json", async () => {
  const c = await (await store()).addComment(makeAnchor("src/api.ts", "new", 1, 1, code), "a");
  expect(JSON.parse((await run(["comments", "--json"])).out)).toMatchObject({
    worktree: repo.dir,
    branch: "main",
    comments: [{ id: c.id, path: "src/api.ts", startLine: 1, outdated: false }],
  });
});

test("only sees the comments of the current worktree, from any subfolder", async () => {
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat", linked);
  await (await store(linked)).addComment(makeAnchor("src/api.ts", "new", 1, 1, code), "on feat");
  expect((await run(["comments"])).out).toBe("No open comments.\n");
  expect((await run(["comments"], { cwd: join(linked, "src") })).out).toContain("on feat");
});

test("replies as the llm, from arguments or stdin", async () => {
  const s = await store();
  const c = await s.addComment(makeAnchor("src/api.ts", "new", 1, 1, code), "a");
  expect(await run(["reply", c.id.slice(0, 4), "- listo --json"])).toMatchObject({ status: 0 });
  expect(await run(["reply", c.id, "-"], { stdin: "uno\ndos\n" })).toMatchObject({ status: 0 });
  expect((await s.load()).comments[0]!.messages.slice(1).map((m) => [m.author, m.body])).toEqual([
    ["llm", "- listo --json"],
    ["llm", "uno\ndos"],
  ]);
});

test("comments as the llm on a line of the changes", async () => {
  await repo.write("src/api.ts", code.with(1, "  const x = load(1)").join("\n") + "\n");
  expect(await run(["comment", "src/api.ts:2-3", "- why 1?"])).toMatchObject({ status: 0, err: "" });
  expect(await run(["comment", "--old", "src/api.ts:2", "-"], { stdin: "it had\nno arguments\n" })).toMatchObject({ status: 0 });
  expect((await (await store()).load()).comments).toMatchObject([
    { readCount: 0, anchor: { side: "new", startLine: 2, endLine: 3 }, messages: [{ author: "llm", body: "- why 1?" }] },
    { anchor: { side: "old", code: ["  const x = load()"] }, messages: [{ body: "it had\nno arguments" }] },
  ]);
  for (const place of ["src/api.ts:90", "src/api.ts", "other.ts:1"]) expect(await run(["comment", place, "x"])).toMatchObject({ status: 1, out: "" });
});

test("fails with a message on stderr", async () => {
  const outside = await tempDir();
  for (const result of [
    await run(["comments"], { cwd: outside }),
    await run(["reply", "deadbeef", "x"]),
    await run(["reply"]),
    await run(["comments", "--nope"]),
    await run(["nope"]),
  ]) {
    expect(result).toMatchObject({ status: 1, out: "" });
    expect(result.err).toMatch(/\S/);
  }
});

test("names the folder that needs permission when .git is read-only", async () => {
  const c = await (await store()).addComment(makeAnchor("src/api.ts", "new", 1, 1, code), "a");
  const folder = dirname((await store()).file);
  const bin = join(repo.dir, "../bin");
  await mkdir(bin);
  await build({ entryPoints: ["src/bin.ts"], bundle: true, platform: "node", format: "esm", outfile: join(bin, "cli.mjs"), logLevel: "silent" });
  await chmod(join(repo.dir, ".."), 0o755);
  await promisify(execFile)("chmod", ["-R", "a+rX", repo.dir]);
  await chmod(folder, 0o555);
  const attempt = promisify(execFile)(process.execPath, [join(bin, "cli.mjs"), "reply", c.id, "x"], {
    cwd: repo.dir,
    uid: process.getuid?.() === 0 ? 65534 : undefined, // root ignores permissions
    env: { PATH: process.env.PATH, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" },
  });
  await expect(attempt).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(folder) });
  await chmod(folder, 0o755);
});

test("instructions teach the llm the commands and leave resolving to the user", async () => {
  const { out } = await run(["instructions"]);
  expect(out).toContain("review comments");
  expect(out).toContain("review reply");
  expect(out).toMatch(/not .*resolved/i);
});
