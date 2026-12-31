import { createHash } from "node:crypto";
import { chmod, readFile as fsRead, rename, rm, symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { listBranches, listFiles, MAX_BYTES, readFile, resolveBase, splitLines } from "../src/core/diff";
import { currentWorktree } from "../src/core/worktrees";
import { makeRepo, runGit, type TestRepo } from "./helpers/repo";

let repo: TestRepo;
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const wt = async (dir = repo.dir) => (await currentWorktree(dir)).worktree;
async function files(chosen: string | null = null) {
  const w = await wt();
  return listFiles(w, await resolveBase(w, chosen));
}
async function open(path: string) {
  const w = await wt();
  return readFile(w, await resolveBase(w, null), path);
}

beforeEach(async () => {
  repo = await makeRepo();
  await repo.write("a.ts", numbered(20));
  await repo.commit("first");
});
afterEach(() => repo.cleanup());

test("without a remote, compares a branch with the point where it left main", async () => {
  const fork = (await repo.git("rev-parse", "HEAD")).trim();
  await repo.git("switch", "-q", "-c", "feat");
  await repo.write("one.ts", "1\n");
  await repo.commit("one");
  await repo.write("two.ts", "2\n");
  await repo.commit("two");
  await repo.git("switch", "-q", "main");
  await repo.write("later.ts", "x\n");
  await repo.commit("later on main");
  await repo.git("switch", "-q", "feat");
  expect(await resolveBase(await wt(), null)).toEqual({ ref: "main", commit: fork, reason: "main" });
  expect((await files()).map((f) => f.path)).toEqual(["one.ts", "two.ts"]);
});

test("prefers the chosen base, then the upstream, then origin/HEAD", async () => {
  const origin = join(repo.dir, "../origin.git");
  await repo.git("clone", "-q", "--bare", ".", origin);
  await repo.git("remote", "add", "origin", origin);
  await repo.git("fetch", "-q");
  await repo.git("remote", "set-head", "origin", "main");
  await repo.git("switch", "-q", "-c", "feat");
  expect(await resolveBase(await wt(), null)).toMatchObject({ ref: "origin/main", reason: "main" });
  await repo.git("push", "-q", "-u", "origin", "feat");
  expect(await resolveBase(await wt(), null)).toMatchObject({ ref: "origin/feat", reason: "upstream" });
  expect(await resolveBase(await wt(), "main")).toMatchObject({ ref: "main", reason: "chosen" });
  await expect(resolveBase(await wt(), "nope")).rejects.toThrow("nope");
  expect(await listBranches(await wt())).toEqual(["feat", "main", "origin/feat", "origin/main"]);
});

test("falls back to master and then to the empty tree", async () => {
  await repo.git("branch", "-m", "main", "master");
  await repo.git("switch", "-q", "-c", "feat");
  expect(await resolveBase(await wt(), null)).toMatchObject({ ref: "master" });
  await repo.git("branch", "-D", "master");
  expect(await resolveBase(await wt(), null)).toMatchObject({ ref: null, reason: "empty" });
  expect((await files()).map((f) => f.status)).toEqual(["added"]);
});

test("combines commits, staged, unstaged and new files, without ignored ones", async () => {
  await repo.git("switch", "-q", "-c", "feat");
  await repo.write(".gitignore", "ignored.ts\n");
  await repo.commit("committed");
  await repo.write("staged.ts", "s\n");
  await repo.git("add", "staged.ts");
  await repo.write("a.ts", numbered(21));
  await repo.write("new.ts", "n1\nn2\n");
  await repo.write("ignored.ts", "no\n");
  expect((await files()).map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
    [".gitignore", "added", 1, 0],
    ["a.ts", "modified", 1, 0],
    ["new.ts", "added", 2, 0],
    ["staged.ts", "added", 1, 0],
  ]);
  expect((await open("new.ts")).hunks).toEqual([{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }]);
});

test("reports deleted, renamed and empty files", async () => {
  await repo.write("gone.ts", "bye\n");
  await repo.commit("add gone");
  await rm(join(repo.dir, "gone.ts"));
  await rename(join(repo.dir, "a.ts"), join(repo.dir, "b.ts"));
  await repo.git("add", "-A");
  await repo.write("empty.ts", "");
  expect(await files()).toMatchObject([
    { path: "b.ts", oldPath: "a.ts", status: "renamed" },
    { path: "empty.ts", status: "added", additions: 0 },
    { path: "gone.ts", status: "deleted", deletions: 1 },
  ]);
  expect(await open("gone.ts")).toMatchObject({
    oldText: "bye\n",
    newText: null,
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 }],
  });
  expect(await open("empty.ts")).toMatchObject({ newText: "", hunks: [], omitted: null });
});

test("a file untracked with rm --cached appears once, as modified", async () => {
  await repo.git("rm", "-q", "--cached", "a.ts");
  await repo.write("a.ts", numbered(21));
  expect(await files()).toMatchObject([{ path: "a.ts", status: "modified" }]);
  expect((await open("a.ts")).hunks).toEqual([{ oldStart: 20, oldLines: 0, newStart: 21, newLines: 1 }]);
});

test("a conflicted file appears once", async () => {
  await repo.git("switch", "-q", "-c", "feat");
  await repo.write("a.ts", "feat\n");
  await repo.commit("feat");
  await repo.git("switch", "-q", "main");
  await repo.write("a.ts", "main\n");
  await repo.commit("main");
  await repo.git("switch", "-q", "feat");
  await expect(repo.git("merge", "main")).rejects.toThrow();
  expect((await files()).map((f) => f.path)).toEqual(["a.ts"]);
  expect((await open("a.ts")).newText).toContain("<<<<<<<");
});

test("a repo without commits shows everything as added", async () => {
  const empty = await makeRepo();
  await empty.write("x.ts", "x\n");
  await empty.write("y.ts", "y\n");
  await empty.git("add", "x.ts");
  const w = await wt(empty.dir);
  expect((await listFiles(w, await resolveBase(w, null))).map((f) => [f.path, f.status])).toEqual([
    ["x.ts", "added"],
    ["y.ts", "added"],
  ]);
  await empty.cleanup();
});

test.each(["con espacio ñ.ts", 'a"b.ts', "a\nb.ts", ":(top)x.ts", "-rf.ts", "[ab].ts"])("handles the path %j", async (path) => {
  await repo.write(path, "old\n");
  await repo.commit("odd path");
  await repo.write(path, "new\n");
  expect((await files()).map((f) => f.path)).toEqual([path]);
  expect(await open(path)).toMatchObject({ oldText: "old\n", newText: "new\n", hunks: [{ oldStart: 1, newStart: 1 }] });
});

test("user diff settings do not change the result", async () => {
  await repo.write("a.ts", numbered(20).replace("line 10\n", "changed\n"));
  const clean = await open("a.ts");
  expect(clean.hunks).toEqual([{ oldStart: 10, oldLines: 1, newStart: 10, newLines: 1 }]);
  for (const [k, v] of [["color.ui", "always"], ["diff.noprefix", "true"], ["diff.external", "/bin/false"], ["diff.context", "0"], ["diff.renames", "false"]] as const)
    await repo.git("config", k, v);
  expect(await open("a.ts")).toEqual(clean);
});

test("handles CRLF and a missing final newline", async () => {
  expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
  expect(splitLines("a\n\n")).toEqual(["a", ""]);
  expect(splitLines("")).toEqual([]);
  await repo.write("crlf.ts", "a\r\nb\r\nc");
  await repo.commit("crlf");
  await repo.write("crlf.ts", "a\r\nb\r\nc\r\nd");
  expect((await open("crlf.ts")).hunks).toEqual([{ oldStart: 3, oldLines: 0, newStart: 4, newLines: 1 }]);
});

test("omits binary, large and submodule content", async () => {
  await repo.write("img.png", Buffer.from([1, 0, 2]));
  await repo.write("big.txt", "x".repeat(MAX_BYTES + 1));
  const other = await makeRepo();
  await other.commit("x");
  await repo.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", other.dir, "sub");
  for (const [path, omitted] of [["img.png", "binary"], ["big.txt", "large"], ["sub", "submodule"]])
    expect(await open(path!)).toMatchObject({ omitted, oldText: null, newText: null, hunks: [] });
  await repo.commit("track them");
  await repo.write("img.png", Buffer.from([1, 0, 3]));
  await repo.write("big.txt", "small now\n");
  expect(await open("img.png")).toMatchObject({ omitted: "binary", file: { binary: true } });
  expect(await open("big.txt")).toMatchObject({ omitted: "large" });
  await other.cleanup();
});

test("a nested repo is listed without reading it", async () => {
  await repo.write("nested/x.ts", "x\n");
  await runGit(join(repo.dir, "nested"), "init", "-q");
  expect(await files()).toMatchObject([{ path: "nested", kind: "submodule" }]);
  expect(await open("nested")).toMatchObject({ omitted: "submodule" });
});

test("shows where a symlink points, never what it points to", async () => {
  await symlink("/etc/passwd", join(repo.dir, "link"));
  expect(await open("link")).toMatchObject({ newText: "/etc/passwd" });
});

test("only opens files that are part of the diff", async () => {
  await repo.write("b.ts", "b\n");
  for (const path of ["../x", "/etc/passwd", "a.ts"]) await expect(open(path)).rejects.toThrow();
});

test("never writes the index", async () => {
  const hash = async () => createHash("sha256").update(await fsRead(join(repo.dir, ".git/index"))).digest("hex");
  await repo.write("a.ts", numbered(20)); // same content, new mtime
  await repo.write("b.ts", "b\n");
  const before = await hash();
  expect((await files()).map((f) => f.path)).toEqual(["b.ts"]);
  await open("b.ts");
  expect(await hash()).toBe(before);
});

test("a touched file with the same content is not a change, and the index stays as is", async () => {
  await repo.write("run.sh", "x\n");
  await repo.write("img.png", Buffer.from([1, 0, 2]));
  await repo.commit("more");
  const read = () => fsRead(join(repo.dir, ".git/index"), "base64");
  const before = await read();
  const later = new Date(Date.now() + 5_000);
  for (const f of ["a.ts", "img.png", "run.sh"]) await utimes(join(repo.dir, f), later, later);
  await chmod(join(repo.dir, "run.sh"), 0o755);
  expect((await files()).map((f) => f.path)).toEqual(["run.sh"]);
  expect(await read()).toBe(before);
});

test.each([["core.autocrlf", "input"], ["core.autocrlf", "true"], ["text=auto", ""]])("CRLF files keep small diffs with %s %s", async (setting, value) => {
  await repo.write("crlf.ts", "a\r\nb\r\nc\r\nd\r\n");
  await repo.commit("crlf");
  if (value) await repo.git("config", setting, value);
  else await repo.write(".gitattributes", "* text=auto\n");
  await repo.write("crlf.ts", "a\r\nb\r\nX\r\nd\r\n");
  expect((await open("crlf.ts")).hunks).toEqual([{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1 }]);
});

test("with a clean filter, hunks match the text on screen", async () => {
  await repo.git("config", "filter.strip.clean", "grep -v OUTPUT");
  await repo.write(".gitattributes", "*.nb filter=strip\n");
  await repo.write("x.nb", "a\nOUTPUT\nb\n");
  await repo.commit("filtered");
  await repo.write("x.nb", "a\nOUTPUT\nB\n");
  expect(await open("x.nb")).toMatchObject({ oldText: "a\nb\n", hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 2 }] });
});
