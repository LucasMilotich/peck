import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { makeAnchor, type Anchor } from "../core/anchor";
import { addProject, getPrefs, listProjects, removeProject, setPrefs, type Project } from "../core/config";
import {
  listBranches, listFiles, readFile, resolveBase, resolveBaseOrDefault, splitLines,
  type Base, type ChangedFile, type FileContent,
} from "../core/diff";
import { gitText } from "../core/git";
import { locateComments, ReviewStore, type Draft, type LocatedComment, type Review } from "../core/reviews";
import { listWorktrees, reviewKey, type Repo, type Worktree } from "../core/worktrees";
import { highlight, type Token } from "../highlight";
import { pickFolder } from "./folder-picker";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface WorktreeSummary extends Worktree {
  files: number;
  openComments: number;
  unread: number;
  error: string | null;
}

export interface ProjectSummary extends Project {
  worktrees: WorktreeSummary[];
  error: string | null;
}

export interface ReviewState {
  /** Which review this is: it changes when the worktree switches branches. */
  reviewKey: string;
  worktree: Worktree;
  base: Base;
  chosenBase: string | null;
  baseError: string | null;
  branches: string[];
  files: ChangedFile[];
  comments: LocatedComment[];
  drafts: Draft[];
  version: string;
  /** Like version, but ignores comments and drafts. */
  filesVersion: string;
}

export interface OpenedFile extends FileContent {
  oldTokens: Token[][];
  newTokens: Token[][];
}

interface Context {
  wt: Worktree;
  store: ReviewStore;
  review: Review;
  base: Base;
  baseError: string | null;
}

type Fields = Record<string, unknown>;

export function createApi(appVersion: string) {
  const repoOf = new Map<string, Repo>();
  /** Last file list of each worktree, valid while its version does not change. */
  const listings = new Map<string, { version: string; base: Base; files: ChangedFile[] }>();

  async function findWorktree(id: string): Promise<{ repo: Repo; wt: Worktree }> {
    const projects = (await listProjects()).filter((p) => p.available);
    const known = repoOf.get(id);
    projects.sort((a, b) => Number(b.id === known?.id) - Number(a.id === known?.id));
    for (const repo of projects) {
      const wt = (await listWorktrees(repo).catch(() => [])).find((w) => w.id === id);
      if (!wt) continue;
      repoOf.set(id, repo);
      if (wt.missing) throw new HttpError(404, `La carpeta ${wt.path} ya no existe.`);
      return { repo, wt };
    }
    throw new HttpError(404, "No encontramos ese worktree. Puede que se haya borrado.");
  }

  async function openContext(repo: Repo, wt: Worktree): Promise<Context> {
    const store = new ReviewStore(repo, wt);
    const review = await store.load();
    const { base, error } = await resolveBaseOrDefault(wt, review.base);
    return { wt, store, review, base, baseError: error };
  }

  async function filesAt(ctx: Context, version: string): Promise<ChangedFile[]> {
    const cached = listings.get(ctx.wt.id);
    if (cached?.version === version) return cached.files;
    const files = await listFiles(ctx.wt, ctx.base);
    listings.set(ctx.wt.id, { version, base: ctx.base, files });
    return files;
  }

  async function summarize(repo: Repo, wt: Worktree): Promise<WorktreeSummary> {
    const summary = { ...wt, files: 0, openComments: 0, unread: 0, error: null };
    if (wt.missing) return { ...summary, error: "La carpeta ya no existe." };
    try {
      const ctx = await openContext(repo, wt);
      const files = await filesAt(ctx, (await versionOf(ctx)).filesVersion);
      const { comments } = ctx.review;
      return {
        ...summary,
        files: files.length,
        openComments: comments.filter((c) => c.status === "open").length,
        unread: comments.filter((c) => c.messages.length > c.readCount).length,
      };
    } catch (e) {
      return { ...summary, error: (e as Error).message };
    }
  }

  async function projects(): Promise<ProjectSummary[]> {
    const result: ProjectSummary[] = [];
    for (const project of await listProjects()) {
      const summary: ProjectSummary = { ...project, worktrees: [], error: project.available ? null : "No se encuentra el repo." };
      try {
        const worktrees = project.available ? await listWorktrees(project) : [];
        for (let i = 0; i < worktrees.length; i += 4)
          summary.worktrees.push(...(await Promise.all(worktrees.slice(i, i + 4).map((wt) => summarize(project, wt)))));
      } catch (e) {
        summary.error = (e as Error).message;
      }
      result.push(summary);
    }
    return result;
  }

  async function state(ctx: Context): Promise<ReviewState> {
    const versions = await versionOf(ctx); // taken first, so a later change is always noticed
    const files = await filesAt(ctx, versions.filesVersion);
    const [branches, comments] = await Promise.all([
      listBranches(ctx.wt),
      locateComments(ctx.wt, ctx.base, ctx.review.comments, files),
    ]);
    return {
      reviewKey: reviewKey(ctx.wt), worktree: ctx.wt, base: ctx.base, chosenBase: ctx.review.base, baseError: ctx.baseError,
      branches, files, comments, drafts: ctx.review.drafts, ...versions,
    };
  }

  /** Reuses the last listing: checking the whole diff again for every file would be slow. */
  async function openFile(ctx: Context, path: string): Promise<FileContent> {
    let files = listings.get(ctx.wt.id);
    if (files?.base.commit !== ctx.base.commit || !files.files.some((f) => f.path === path)) {
      const { filesVersion } = await versionOf(ctx);
      files = { version: filesVersion, base: ctx.base, files: await listFiles(ctx.wt, ctx.base) };
      listings.set(ctx.wt.id, files);
    }
    if (!files.files.some((f) => f.path === path)) throw new HttpError(404, `"${path}" ya no tiene cambios.`);
    return readFile(ctx.wt, ctx.base, path, files.files);
  }

  async function openHighlighted(ctx: Context, path: string): Promise<OpenedFile> {
    const content = await openFile(ctx, path);
    const [oldTokens, newTokens] = await Promise.all([
      highlight(content.file.oldPath ?? path, content.oldText ?? ""),
      highlight(path, content.newText ?? ""),
    ]);
    return { ...content, oldTokens, newTokens };
  }

  async function addComment(ctx: Context, body: Fields) {
    const path = string(body, "path");
    const side = oneOf(body, "side", ["old", "new"] as const);
    const expected = body.expectedCode;
    const content = await openFile(ctx, path);
    const lines = splitLines((side === "old" ? content.oldText : content.newText) ?? "");
    const start = Number(body.startLine);
    const end = Number(body.endLine);
    const current = lines.slice(start - 1, end);
    if (!Array.isArray(expected) || expected.length !== current.length || current.some((l, i) => l !== expected[i]))
      throw new HttpError(409, "El código cambió mientras escribías. Tu texto sigue acá: revisá la línea y volvé a guardar.");
    return ctx.store.addComment(makeAnchor(path, side, start, end, lines), string(body, "body"));
  }

  async function worktreeRoute(ctx: Context, method: string, rest: string[], url: URL, body: Fields): Promise<unknown> {
    const { store } = ctx;
    const [resource = "", id = "", sub = "", subId = ""] = rest;
    switch (`${method} ${resource}${id && "/:id"}${sub && `/${sub}`}${subId && "/:id"}`) {
      case "GET ":
        return state(ctx);
      case "GET version":
        return { version: (await versionOf(ctx)).version };
      case "GET file":
        return openHighlighted(ctx, url.searchParams.get("path") ?? "");
      case "PUT base": {
        const ref = body.ref === null ? null : string(body, "ref");
        if (ref !== null) await resolveBase(ctx.wt, ref);
        return store.setBase(ref);
      }
      case "PUT drafts":
        return saveDraft(store, body);
      case "POST comments":
        return addComment(ctx, body);
      case "PATCH comments/:id":
        return store.setStatus(id, oneOf(body, "status", ["open", "resolved"] as const));
      case "DELETE comments/:id":
        return store.deleteComment(id);
      case "POST comments/:id/replies":
        return store.reply(id, "user", string(body, "body"));
      case "POST comments/:id/read":
        return store.markRead(id);
      case "PATCH comments/:id/messages/:id":
        return store.editMessage(id, subId, string(body, "body"));
      default:
        throw new HttpError(404, "No encontrado.");
    }
  }

  /**
   * `expectedKey` is the review the page is showing. If the worktree switched branches since,
   * drafts still go to the review they were written for, and other writes are refused.
   */
  return async (method: string, url: URL, input: unknown, expectedKey: string | null): Promise<unknown> => {
    const body = (input && typeof input === "object" ? input : {}) as Fields;
    const [, , root, id, ...rest] = url.pathname.split("/");
    switch (`${method} ${root}${id ? "/:id" : ""}`) {
      case "GET health":
        return { version: appVersion, pid: process.pid };
      case "GET projects":
        return projects();
      case "POST pick-folder":
        return pickFolder();
      case "POST projects":
        return addProject(string(body, "path"));
      case "DELETE projects/:id":
        return removeProject(id!);
      case "GET prefs":
        return getPrefs();
      case "PUT prefs":
        return setPrefs({ view: oneOf(body, "view", ["unified", "split"] as const) });
    }
    if (root !== "wt" || !id) throw new HttpError(404, "No encontrado.");
    const { repo, wt } = await findWorktree(id);
    if (expectedKey !== null && method !== "GET" && expectedKey !== reviewKey(wt)) {
      if (!/^(branch|worktree):./.test(expectedKey)) throw new HttpError(400, "Review inválida.");
      if (method === "PUT" && rest[0] === "drafts") return saveDraft(new ReviewStore(repo, wt, expectedKey), body);
      throw new HttpError(409, "El worktree cambió de rama. Tu texto quedó guardado como borrador en la rama anterior.");
    }
    return worktreeRoute(await openContext(repo, wt), method, rest, url, body);
  };
}

function saveDraft(store: ReviewStore, body: Fields): Promise<void> {
  return store.saveDraft({ key: string(body, "key"), body: string(body, "body"), anchor: (body.anchor ?? null) as Anchor | null });
}

function string(body: Fields, name: string): string {
  const value = body[name];
  if (typeof value !== "string") throw new HttpError(400, `Falta "${name}".`);
  return value;
}

function oneOf<const T extends string>(body: Fields, name: string, values: readonly T[]): T {
  const value = body[name];
  if (!values.includes(value as T)) throw new HttpError(400, `"${name}" tiene que ser ${values.join(" o ")}.`);
  return value as T;
}

/** Fingerprint of everything the screen shows. Cheap enough to ask for every second or two. */
async function versionOf({ wt, store, base }: Context): Promise<{ version: string; filesVersion: string }> {
  const status = await gitText(wt.path, [
    "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty",
  ]);
  const paths = status.split("\0").filter(Boolean).map((entry) => join(wt.path, entry.slice(3)));
  const stamp = (path: string) => lstat(path).then((s) => `${s.mtimeMs}:${s.ctimeMs}:${s.size}`, () => "-");
  const stamps: string[] = [];
  for (let i = 0; i < paths.length; i += 64) stamps.push(...(await Promise.all(paths.slice(i, i + 64).map(stamp))));
  const hash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
  const filesVersion = hash([wt.head, wt.path, reviewKey(wt), base.ref, base.commit, base.reason, status, ...stamps]);
  return { filesVersion, version: hash([filesVersion, await stamp(store.file)]) };
}
