import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { git, GitError, gitText } from "./git";

export interface Repo {
  id: string;
  commonDir: string;
  name: string;
}

export interface Worktree {
  id: string;
  /** A "branch" has no folder: only its commits can be seen, and `path` is the git dir of the repo. */
  kind: "worktree" | "branch";
  path: string;
  gitDir: string;
  branch: string | null;
  head: string | null;
  missing: boolean;
}

export function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

const trimNewline = (s: string) => s.replace(/\r?\n$/, "");
const realpathOr = (path: string) => realpath(path).catch(() => path);

export async function findRepo(path: string): Promise<Repo> {
  const out = await gitText(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return repoFromCommonDir(await realpath(trimNewline(out)));
}

export async function repoFromCommonDir(commonDir: string): Promise<Repo> {
  const main = await configuredWorktree(commonDir);
  const base = basename(commonDir);
  const name = main ? basename(main) : base.startsWith(".") ? basename(dirname(commonDir)) : base.replace(/\.git$/, "");
  return { id: shortHash(commonDir), commonDir, name };
}

/** Submodules keep their git dir elsewhere and point to the checkout with core.worktree. */
async function configuredWorktree(commonDir: string): Promise<string | null> {
  const out = trimNewline(await gitText(commonDir, ["config", "--file", join(commonDir, "config"), "core.worktree"], { okCodes: [1] }));
  return out ? realpathOr(resolve(commonDir, out)) : null;
}

export async function listWorktrees(repo: Repo): Promise<Worktree[]> {
  const out = await gitText(repo.commonDir, ["worktree", "list", "--porcelain", "-z"]);
  const gitDirs = await linkedGitDirs(repo.commonDir);
  const mainPath = await configuredWorktree(repo.commonDir);
  const result: Worktree[] = [];
  for (const [index, block] of out.split("\0\0").filter(Boolean).entries()) {
    const fields = new Map(
      block.split("\0").map((line): [string, string] => {
        const space = line.indexOf(" ");
        return space < 0 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
      }),
    );
    if (fields.has("bare")) continue;
    const isMain = index === 0;
    const path = isMain && mainPath ? mainPath : await realpathOr(fields.get("worktree")!);
    const gitDir = isMain ? repo.commonDir : gitDirs.get(path);
    if (!gitDir) continue;
    const head = fields.get("HEAD");
    result.push({
      id: shortHash(gitDir),
      kind: "worktree",
      path,
      gitDir,
      branch: fields.get("branch")?.replace(/^refs\/heads\//, "") ?? (await rebasingBranch(gitDir)),
      head: head && !/^0+$/.test(head) ? head : null,
      missing: !(await stat(path).then((s) => s.isDirectory(), () => false)),
    });
  }
  return result;
}

/** Maps each linked worktree folder to its private git dir. */
async function linkedGitDirs(commonDir: string): Promise<Map<string, string>> {
  const root = join(commonDir, "worktrees");
  const map = new Map<string, string>();
  for (const name of await readdir(root).catch(() => [])) {
    const gitDir = join(root, name);
    const pointer = await readFile(join(gitDir, "gitdir"), "utf8").catch(() => null);
    if (pointer) map.set(await realpathOr(dirname(resolve(gitDir, trimNewline(pointer)))), gitDir);
  }
  return map;
}

/** Git reports a detached HEAD during a rebase, but the user is still working on that branch. */
async function rebasingBranch(gitDir: string): Promise<string | null> {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    const name = await readFile(join(gitDir, dir, "head-name"), "utf8").catch(() => "");
    if (name.startsWith("refs/heads/")) return trimNewline(name).slice("refs/heads/".length);
  }
  return null;
}

export async function currentWorktree(cwd: string): Promise<{ repo: Repo; worktree: Worktree }> {
  const repo = await findRepo(cwd);
  const gitDir = await realpath(trimNewline((await git(cwd, ["rev-parse", "--absolute-git-dir"])).toString()));
  const worktree = (await listWorktrees(repo)).find((w) => w.gitDir === gitDir);
  if (!worktree) throw new Error("This folder is not a worktree: the repo is bare.");
  return { repo, worktree };
}

/** Comments follow the branch, so they survive removing and recreating a worktree. */
export function reviewKey(wt: Worktree): string {
  return wt.branch ? `branch:${wt.branch}` : `worktree:${wt.gitDir}`;
}

export const branchId = (repo: Repo, name: string) => shortHash(`${repo.commonDir}\0branch\0${name}`);

/** Finds the commit of a local or remote branch, or null if there is no such branch. */
async function branchHead(repo: Repo, name: string): Promise<{ head: string; remote: boolean } | null> {
  for (const [prefix, remote] of [["refs/heads/", false], ["refs/remotes/", true]] as const) {
    const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${prefix}${name}^{commit}`];
    const head = trimNewline(await gitText(repo.commonDir, args, { okCodes: [1, 128] }));
    if (head) return { head, remote };
  }
  return null;
}

/** A branch to look at without checking it out. `missing` when it was deleted. */
export async function branchTarget(repo: Repo, name: string): Promise<Worktree> {
  const found = await branchHead(repo, name);
  return {
    id: branchId(repo, name),
    kind: "branch",
    path: repo.commonDir,
    gitDir: repo.commonDir,
    branch: name,
    head: found?.head ?? null,
    missing: !found,
  };
}

export interface Branch {
  name: string;
  remote: boolean;
  checkedOut: boolean;
}

/** Every branch, latest commit first. */
export async function listAllBranches(repo: Repo): Promise<Branch[]> {
  const format = "--format=%(symref)%00%(refname)";
  const out = await gitText(repo.commonDir, ["for-each-ref", format, "--sort=refname", "--sort=-committerdate", "refs/heads", "refs/remotes"]);
  const checkedOut = new Set((await listWorktrees(repo)).map((w) => w.branch));
  return out
    .split("\n")
    .filter((line) => line.startsWith("\0"))
    .map((line) => {
      const remote = line.startsWith("\0refs/remotes/");
      const name = line.slice(remote ? "\0refs/remotes/".length : "\0refs/heads/".length);
      return { name, remote, checkedOut: !remote && checkedOut.has(name) };
    });
}

/** Where a new worktree would go, following how the existing ones are laid out. */
export async function suggestLocation(repo: Repo): Promise<{ folder: string; prefix: string }> {
  const worktrees = (await listWorktrees(repo)).filter((w) => !w.missing);
  const linked = worktrees.findLast((w) => w.gitDir !== repo.commonDir);
  const main = worktrees.find((w) => w.gitDir === repo.commonDir);
  const folder = dirname(linked?.path ?? main?.path ?? repo.commonDir);
  const prefix = `${repo.name}-`;
  return { folder, prefix: linked && !basename(linked.path).startsWith(prefix) ? "" : prefix };
}

/** `from` is where a new branch starts, or null to use an existing one. */
export async function createWorktree(repo: Repo, branch: string, from: string | null, path: string): Promise<Worktree> {
  if (!isAbsolute(path)) throw new Error("Enter the full path of the folder.");
  let local = branch;
  let args: string[];
  if (from !== null) args = ["--no-track", "-b", branch, "--", path, from];
  else {
    const found = await branchHead(repo, branch);
    if (!found) throw new Error(`The branch "${branch}" does not exist.`);
    if (found.remote) {
      const remotes = (await gitText(repo.commonDir, ["remote"])).split("\n").filter(Boolean);
      const remote = remotes.filter((r) => branch.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
      local = remote ? branch.slice(remote.length + 1) : branch;
      if (await branchHead(repo, local).then((b) => b && !b.remote)) throw new Error(`You already have a local branch "${local}": pick that one.`);
      args = ["--track", "-b", local, "--", path, branch];
    } else args = ["--", path, branch];
  }
  if (from !== null && branch.startsWith("-")) throw new Error(`"${branch}" is not a valid branch name.`);
  try {
    await git(repo.commonDir, ["worktree", "add", ...args], { runsHooks: true });
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    const reason = e.stderr.split("\n").filter((line) => /^(fatal|error):/.test(line)).join(" ") || e.message;
    throw new Error(`Git could not create the worktree. ${reason}`);
  }
  const created = (await listWorktrees(repo)).find((w) => w.branch === local);
  if (!created) throw new Error("Git created the worktree, but we could not find it.");
  return created;
}
