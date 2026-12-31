import { mkdir, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { makeAnchor } from "../src/core/anchor";
import { addProject, configDir, getPrefs, getToken, listProjects, removeProject, setPrefs } from "../src/core/config";
import { ReviewStore } from "../src/core/reviews";
import { currentWorktree } from "../src/core/worktrees";
import { makeRepo, type TestRepo } from "./helpers/repo";

let repo: TestRepo;
beforeEach(async () => {
  repo = await makeRepo();
  await repo.commit("first");
  vi.stubEnv("LOCAL_REVIEW_HOME", join(repo.dir, "../home"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await repo.cleanup();
});

test("two worktrees of a repo are one project", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat", "../linked");
  const added = await addProject(repo.dir);
  await addProject(join(repo.dir, "../linked"));
  expect(await listProjects()).toEqual([{ id: added.id, commonDir: join(repo.dir, ".git"), name: "repo", available: true, branches: [] }]);
});

test("removing a project keeps its comments", async () => {
  const { repo: r, worktree } = await currentWorktree(repo.dir);
  await new ReviewStore(r, worktree).addComment(makeAnchor("a", "new", 1, 1, ["x"]), "keep me");
  await addProject(repo.dir);
  await removeProject(r.id);
  expect(await listProjects()).toEqual([]);
  expect((await new ReviewStore(r, worktree).load()).comments).toHaveLength(1);
});

test("a deleted repo stays listed as unavailable", async () => {
  await addProject(repo.dir);
  await rm(repo.dir, { recursive: true });
  expect(await listProjects()).toMatchObject([{ available: false }]);
});

test("expands ~ and explains bad paths", async () => {
  vi.stubEnv("HOME", join(repo.dir, ".."));
  await symlink(repo.dir, join(repo.dir, "../link"));
  expect((await addProject(" ~/repo ")).name).toBe("repo");
  expect(await addProject("~/link")).toEqual(await addProject("~/repo"));
  await mkdir(join(repo.dir, "../plain"));
  await expect(addProject("~/plain")).rejects.toThrow(/is not a git repo/);
  await expect(addProject("~/nope")).rejects.toThrow(/does not exist/);
  await expect(addProject("repo")).rejects.toThrow(/full path/);
});

test("preferences and token persist", async () => {
  expect(await getPrefs()).toEqual({ view: "unified", sidebarWidth: 250, filesWidth: 240, sidebarCollapsed: false, filesCollapsed: false, aiOpen: false, aiSide: "right", aiWidth: 340, aiHeight: 280 });
  await setPrefs({ view: "split" });
  await setPrefs({ filesWidth: 300 });
  expect(await getPrefs()).toEqual({ view: "split", sidebarWidth: 250, filesWidth: 300, sidebarCollapsed: false, filesCollapsed: false, aiOpen: false, aiSide: "right", aiWidth: 340, aiHeight: 280 });
  const [a, b] = await Promise.all([getToken(), getToken()]);
  expect(a).toMatch(/^[0-9a-f]{64}$/);
  expect([b, await getToken()]).toEqual([a, a]);
  expect((await stat(join(configDir(), "token.json"))).mode & 0o777).toBe(0o600);
});
