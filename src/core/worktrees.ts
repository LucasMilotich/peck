import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { git, gitText } from "./git";

export interface Repo {
  id: string;
  commonDir: string;
  name: string;
}

export interface Worktree {
  id: string;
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
  if (!worktree) throw new Error("Esta carpeta no es un worktree: el repo es bare.");
  return { repo, worktree };
}

/** Comments follow the branch, so they survive removing and recreating a worktree. */
export function reviewKey(wt: Worktree): string {
  return wt.branch ? `branch:${wt.branch}` : `worktree:${wt.gitDir}`;
}
