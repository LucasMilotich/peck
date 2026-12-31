import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile as fsRead, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { git, GitError, gitText } from "./git";
import type { Worktree } from "./worktrees";

export const MAX_BYTES = 1_048_576;

export interface Base {
  ref: string | null;
  commit: string;
  reason: "chosen" | "upstream" | "main" | "empty";
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface ChangedFile {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  kind: "file" | "symlink" | "submodule";
  oldSha: string | null;
  /** Only known for committed content. */
  newSha: string | null;
}

/** A block of changed lines, without context. With zero lines, `start` is the line before the block. */
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export interface FileContent {
  file: ChangedFile;
  hunks: Hunk[];
  oldText: string | null;
  newText: string | null;
  omitted: "binary" | "large" | "submodule" | null;
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** Returns trimmed output, or null when git says there is no such thing. */
async function query(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitText(cwd, args)).trim() || null;
  } catch (e) {
    if (e instanceof GitError && e.code !== null) return null;
    throw e;
  }
}

const commitOf = (wt: Worktree, ref: string) =>
  query(wt.path, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);

export async function resolveBase(wt: Worktree, chosen: string | null): Promise<Base> {
  const against = async (ref: string, reason: Base["reason"]): Promise<Base | null> => {
    const commit = await commitOf(wt, ref);
    if (!commit) return null;
    // Unrelated histories have no merge base: compare directly.
    return { ref, reason, commit: (wt.head && (await query(wt.path, ["merge-base", wt.head, commit]))) || commit };
  };

  if (chosen !== null) {
    const base = await against(chosen, "chosen");
    if (!base) throw new Error(`The base "${chosen}" does not exist in this repo.`);
    return base;
  }
  if (wt.head) {
    const upstream = wt.branch && (await symbolicName(wt.path, `${wt.branch}@{upstream}`));
    const base = upstream && (await against(upstream, "upstream"));
    if (base) return base;
    const main = await mainBranch(wt.path);
    const mainBase = main && (await against(main, "main"));
    if (mainBase) return mainBase;
  }
  const emptyTree = await gitText(wt.path, ["hash-object", "-t", "tree", "/dev/null"]);
  return { ref: null, commit: emptyTree.trim(), reason: "empty" };
}

const symbolicName = (cwd: string, ref: string) => query(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", ref]);

/** The branch that others start from: the default one of the remote, main or master. */
export async function mainBranch(cwd: string): Promise<string | null> {
  for (const ref of [await symbolicName(cwd, "origin/HEAD"), "main", "master"])
    if (ref && (await query(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))) return ref;
  return null;
}

/** Like resolveBase, but a chosen base that no longer exists falls back to the automatic one. */
export async function resolveBaseOrDefault(wt: Worktree, chosen: string | null): Promise<{ base: Base; error: string | null }> {
  try {
    return { base: await resolveBase(wt, chosen), error: null };
  } catch (e) {
    if (chosen === null) throw e;
    return { base: await resolveBase(wt, null), error: (e as Error).message };
  }
}

export async function listBranches(wt: Worktree): Promise<string[]> {
  const out = await gitText(wt.path, ["for-each-ref", "--format=%(symref)%00%(refname:short)", "refs/heads", "refs/remotes"]);
  return out
    .split("\n")
    .filter((line) => line.startsWith("\0"))
    .map((line) => line.slice(1));
}

/** autoRefreshIndex would make a plain diff write the index of the repo. */
const DIFF = [
  "-c", "diff.autoRefreshIndex=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", "--no-abbrev",
  "--ignore-submodules=dirty", "--inter-hunk-context=0", "-M",
];

export async function listFiles(wt: Worktree, base: Base): Promise<ChangedFile[]> {
  if (wt.kind === "branch") {
    const diff = await gitText(wt.path, [...DIFF, "--raw", "--numstat", "-z", base.commit, wt.head!, "--"]);
    return sorted(parseChanges(diff).files);
  }
  const [diff, untracked] = await Promise.all([
    gitText(wt.path, [...DIFF, "--raw", "--numstat", "-z", base.commit, "--"]),
    gitText(wt.path, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const { files, suspects } = parseChanges(diff);
  for (const path of await sameContent(wt, suspects)) files.delete(path);
  const newPaths = untracked.split("\0").filter(Boolean);
  for (let i = 0; i < newPaths.length; i += 32) {
    const batch = await Promise.all(newPaths.slice(i, i + 32).map((p) => describeUntracked(wt, p)));
    for (const file of batch) {
      if (!file) continue;
      const tracked = files.get(file.path);
      // Removed from the index but still on disk: for a reviewer, that is an edit.
      if (tracked) files.set(file.path, { ...file, status: "modified", oldSha: tracked.oldSha, deletions: tracked.deletions });
      else files.set(file.path, file);
    }
  }
  return sorted(files);
}

const sorted = (files: Map<string, ChangedFile>) => [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** Parses `git diff --raw --numstat -z`: every raw entry comes first, then every numstat entry. */
function parseChanges(out: string): { files: Map<string, ChangedFile>; suspects: ChangedFile[] } {
  const files = new Map<string, ChangedFile>();
  const sameMode = new Set<ChangedFile>();
  const tokens = out.split("\0");
  let i = 0;
  while (tokens[i]?.startsWith(":")) {
    const [oldMode, newMode, oldSha, newSha, status] = tokens[i++]!.slice(1).split(" ") as [string, string, string, string, string];
    const first = tokens[i++]!;
    const moved = status[0] === "R" || status[0] === "C";
    const path = moved ? tokens[i++]! : first;
    if (files.has(path) && status === "U") continue;
    const mode = newMode === "000000" ? oldMode : newMode;
    const file: ChangedFile = {
      path,
      oldPath: moved ? first : null,
      status: moved ? "renamed" : status === "A" ? "added" : status === "D" ? "deleted" : "modified",
      additions: 0,
      deletions: 0,
      binary: false,
      kind: mode === "160000" ? "submodule" : mode === "120000" ? "symlink" : "file",
      oldSha: /^0+$/.test(oldSha) ? null : oldSha,
      newSha: /^0+$/.test(newSha) ? null : newSha,
    };
    files.set(path, file);
    if (status === "M" && oldMode === newMode && file.kind === "file") sameMode.add(file);
  }
  while (i < tokens.length && tokens[i]) {
    const [added, deleted, inline] = splitStat(tokens[i++]!);
    let path = inline;
    if (path === "") {
      i++; // old name of a rename
      path = tokens[i++]!;
    }
    const file = files.get(path);
    if (!file) continue;
    if (added === "-") file.binary = true;
    else {
      file.additions = Number(added);
      file.deletions = Number(deleted);
    }
  }
  // Without refreshing the index, git also lists files that were only touched.
  return { files, suspects: [...sameMode].filter((f) => f.binary || f.additions + f.deletions === 0) };
}

async function sameContent(wt: Worktree, files: ChangedFile[]): Promise<string[]> {
  const same: string[] = [];
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const hashes = await query(wt.path, ["hash-object", "--", ...batch.map((f) => f.path)]);
    hashes?.split("\n").forEach((sha, k) => sha === batch[k]!.oldSha && same.push(batch[k]!.path));
  }
  return same;
}

function splitStat(token: string): [string, string, string] {
  const a = token.indexOf("\t");
  const b = token.indexOf("\t", a + 1);
  return [token.slice(0, a), token.slice(a + 1, b), token.slice(b + 1)];
}

async function describeUntracked(wt: Worktree, listed: string): Promise<ChangedFile | null> {
  const file: ChangedFile = {
    path: listed.replace(/\/$/, ""),
    oldPath: null,
    status: "added",
    additions: 0,
    deletions: 0,
    binary: false,
    kind: "file",
    oldSha: null,
    newSha: null,
  };
  if (listed.endsWith("/")) return { ...file, kind: "submodule" };
  try {
    const info = await lstat(join(wt.path, listed));
    if (info.isSymbolicLink()) return { ...file, kind: "symlink", additions: 1 };
    if (!info.isFile()) return null;
    if (info.size > MAX_BYTES) return file;
    const content = await fsRead(join(wt.path, listed));
    if (isBinary(content)) return { ...file, binary: true };
    return { ...file, additions: splitLines(content.toString("utf8")).length };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; // deleted while listing
    if ((e as NodeJS.ErrnoException).code === "EACCES") return file;
    throw e;
  }
}

const isBinary = (content: Buffer) => content.subarray(0, 8000).includes(0);

/** `files` avoids listing the whole diff again when the caller already has it. */
export async function readFile(wt: Worktree, base: Base, path: string, files?: ChangedFile[]): Promise<FileContent> {
  const file = (files ?? (await listFiles(wt, base))).find((f) => f.path === path);
  if (!file) throw new Error(`"${path}" has no changes in this review.`);
  const omit = (omitted: FileContent["omitted"]): FileContent => ({ file, hunks: [], oldText: null, newText: null, omitted });

  if (file.kind === "submodule") return omit("submodule");
  if (file.binary) return omit("binary");
  const oldContent = file.oldSha ? await readBlob(wt, file.oldSha) : null;
  const newContent = file.status === "deleted" ? null : await readNew(wt, file);
  if (oldContent === "large" || newContent === "large") return omit("large");
  if ((oldContent && isBinary(oldContent)) || (newContent && isBinary(newContent))) return omit("binary");

  const oldText = oldContent?.toString("utf8") ?? null;
  const newText = newContent?.toString("utf8") ?? null;
  return { file, oldText, newText, omitted: null, hunks: await findHunks(oldText, newText) };
}

async function readNew(wt: Worktree, file: ChangedFile): Promise<Buffer | "large" | null> {
  if (wt.kind === "worktree") return readWorktreeFile(wt, file.path);
  return file.newSha ? readBlob(wt, file.newSha) : null;
}

/** Identifies what a reviewer sees of a file: it changes when either side does. */
export async function fingerprint(wt: Worktree, file: ChangedFile): Promise<string> {
  const hash = createHash("sha256").update(`${file.kind}\0${file.oldSha}\0${file.status === "deleted"}\0`);
  if (file.status !== "deleted") {
    const full = join(wt.path, file.path);
    if (file.kind === "submodule") hash.update(file.newSha ?? (await query(full, ["rev-parse", "HEAD"]).catch(() => null)) ?? "");
    else if (wt.kind === "branch") hash.update(file.newSha ? await git(wt.path, ["cat-file", "blob", file.newSha]) : "");
    else if (file.kind === "symlink") hash.update(await readlink(full).catch(() => ""));
    else await pipeline(createReadStream(full), hash, { end: false }).catch(() => {});
  }
  return hash.digest("hex").slice(0, 32);
}

export async function readBlob(wt: Worktree, sha: string): Promise<Buffer | "large"> {
  if (Number(await gitText(wt.path, ["cat-file", "-s", sha])) > MAX_BYTES) return "large";
  return git(wt.path, ["cat-file", "blob", sha]);
}

/** Text of a file on disk, or null if it is gone. Symlinks yield their target, never the linked content. */
export async function readWorktreeFile(wt: Worktree, path: string): Promise<Buffer | "large" | null> {
  const full = join(wt.path, path);
  try {
    const root = await realpath(wt.path);
    const parent = await realpath(dirname(full));
    if (parent !== root && !parent.startsWith(root + sep)) throw new Error(`"${path}" is outside the worktree.`);
    const info = await lstat(full);
    if (info.isSymbolicLink()) return Buffer.from(await readlink(full));
    if (!info.isFile()) return null;
    return info.size > MAX_BYTES ? "large" : await fsRead(full);
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw e;
  }
}

/**
 * Compares the same two texts that are shown. Asking git for the diff of the file instead would apply
 * its line ending and clean filter settings, and the line numbers would not match.
 */
async function findHunks(oldText: string | null, newText: string | null): Promise<Hunk[]> {
  const oldLines = splitLines(oldText ?? "");
  const newLines = splitLines(newText ?? "");
  if (oldLines.length === 0 && newLines.length === 0) return [];
  if (oldLines.length === 0) return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: newLines.length }];
  if (newLines.length === 0) return [{ oldStart: 1, oldLines: oldLines.length, newStart: 0, newLines: 0 }];
  const dir = await mkdtemp(join(tmpdir(), "local-review-"));
  try {
    const write = (name: string, lines: string[]) => writeFile(join(dir, name), lines.join("\n") + "\n", { mode: 0o600 });
    await Promise.all([write("old", oldLines), write("new", newLines)]);
    const args = ["-c", "core.autocrlf=false", ...DIFF, "--no-index", "--text", "-U0", "--", "old", "new"];
    const out = await gitText(dir, args, { okCodes: [1] });
    return [...out.matchAll(/(?:^|\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g)].map((m) => ({
      oldStart: Number(m[1]),
      oldLines: Number(m[2] ?? 1),
      newStart: Number(m[3]),
      newLines: Number(m[4] ?? 1),
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
