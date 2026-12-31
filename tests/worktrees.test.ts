import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GitError } from "../src/core/git";
import { currentWorktree, findRepo, listWorktrees, reviewKey } from "../src/core/worktrees";
import { makeRepo, runGit, tempDir, type TestRepo } from "./helpers/repo";

let repo: TestRepo;
beforeEach(async () => {
  repo = await makeRepo();
  await repo.write("a.txt", "one\n");
  await repo.commit("first");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await repo.cleanup();
});

test("root, subfolder and linked worktree belong to the same repo", async () => {
  await mkdir(join(repo.dir, "sub"));
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat", linked);
  const ids = await Promise.all([repo.dir, join(repo.dir, "sub"), linked].map(async (p) => (await findRepo(p)).id));
  expect(new Set(ids).size).toBe(1);
  expect(ids[0]).toMatch(/^[0-9a-f]{16}$/);
});

test("a repo is named after its main worktree folder", async () => {
  expect((await findRepo(repo.dir)).name).toBe("repo");
});

test("a bare repo is named without .git and lists only real worktrees", async () => {
  const bare = join(repo.dir, "../api.git");
  await repo.git("clone", "-q", "--bare", ".", bare);
  await runGit(bare, "worktree", "add", "-q", "-b", "feat", "../wt");
  const found = await findRepo(bare);
  expect(found.name).toBe("api");
  expect((await listWorktrees(found)).map((w) => w.branch)).toEqual(["feat"]);
});

test("lists every worktree with its branch", async () => {
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat/login", linked);
  const list = await listWorktrees(await findRepo(repo.dir));
  expect(list.map((w) => [w.path, w.branch, w.missing])).toEqual([
    [repo.dir, "main", false],
    [linked, "feat/login", false],
  ]);
  expect(reviewKey(list[1]!)).toBe("branch:feat/login");
});

test("reports a worktree whose folder was deleted as missing", async () => {
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat", linked);
  await rm(linked, { recursive: true });
  const list = await listWorktrees(await findRepo(repo.dir));
  expect(list.map((w) => w.missing)).toEqual([false, true]);
});

test("a detached worktree keys its review by worktree", async () => {
  await repo.git("checkout", "-q", "--detach");
  const { worktree } = await currentWorktree(repo.dir);
  expect(worktree.branch).toBeNull();
  expect(reviewKey(worktree)).toBe(`worktree:${worktree.gitDir}`);
});

test("keeps the branch while a rebase is stopped on a conflict", async () => {
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat", linked);
  await repo.write("a.txt", "main\n");
  await repo.commit("main change");
  await runGit(linked, "rm", "-q", "a.txt");
  await runGit(linked, "commit", "-q", "-m", "feat change");
  await expect(runGit(linked, "rebase", "main")).rejects.toThrow();
  expect((await currentWorktree(linked)).worktree.branch).toBe("feat");
});

test("ignores git location variables inherited from a hook", async () => {
  const other = await makeRepo();
  vi.stubEnv("GIT_DIR", join(other.dir, ".git"));
  vi.stubEnv("GIT_INDEX_FILE", join(other.dir, ".git/index"));
  expect((await findRepo(repo.dir)).commonDir).toBe(join(repo.dir, ".git"));
  await other.cleanup();
});

test("a repo without commits has no head", async () => {
  const empty = await makeRepo();
  const { worktree } = await currentWorktree(empty.dir);
  expect(worktree).toMatchObject({ head: null, branch: "main" });
  await empty.cleanup();
});

test("a submodule resolves to its checkout folder", async () => {
  const host = await makeRepo();
  await host.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", repo.dir, "libs/sub");
  const { worktree } = await currentWorktree(join(host.dir, "libs/sub"));
  expect(worktree.path).toBe(join(host.dir, "libs/sub"));
  await host.cleanup();
});

test("rejects a folder that is not a repo", async () => {
  const dir = await tempDir();
  await expect(findRepo(dir)).rejects.toBeInstanceOf(GitError);
  await rm(dir, { recursive: true });
});
