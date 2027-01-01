import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { makeAnchor, type Anchor } from "../core/anchor";
import { addProject, expandHome, getPrefs, listProjects, removeProject, setBranchShown, setPrefs, type Project } from "../core/config";
import {
  fingerprint, listBranches, listFiles, mainBranch, readFile, resolveBase, resolveBaseOrDefault, splitLines,
  type Base, type ChangedFile, type FileContent,
} from "../core/diff";
import { gitText } from "../core/git";
import { locateComments, ReviewStore, type Draft, type LocatedComment, type Review } from "../core/reviews";
import type { Prefs } from "../core/prefs";
import {
  branchId, branchTarget, createWorktree, listAllBranches, listWorktrees, reviewKey, suggestLocation,
  type Branch, type Repo, type Worktree,
} from "../core/worktrees";
import { highlight, type Token } from "../highlight";
import { addReviewer, checkedUrl, listReviewers, removeReviewer, TOOL_IDS, updateReviewer, type Reviewer, type ReviewerInput } from "../core/reviewers";
import { AiReviews, type AiReview } from "./ai-review";
import { listExtras } from "./extras";
import { pickFolder } from "./folder-picker";
import { findLocalServers, listLocalModels } from "./local-llm";
import { cancelLogin, login } from "./login";
import { openTerminal } from "./terminal";
import { listTools } from "./tools";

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

export interface BranchList {
  branches: Branch[];
  /** Where new branches start by default. */
  main: string | null;
  /** Suggested place for a new worktree: folder + prefix + branch. */
  folder: string;
  prefix: string;
}

export interface ReviewState {
  /** Which review this is: it changes when the worktree switches branches. */
  reviewKey: string;
  projectId: string;
  worktree: Worktree;
  base: Base;
  chosenBase: string | null;
  baseError: string | null;
  branches: string[];
  files: ChangedFile[];
  comments: LocatedComment[];
  drafts: Draft[];
  ai: AiReview[];
  /** The code of each comment with its colors, by the id of the comment. */
  snippets: Record<string, Token[][]>;
  /** Files marked as read that are still as they were. */
  viewed: string[];
  changedSinceViewed: string[];
  version: string;
  /** Like version, but ignores comments and drafts. */
  filesVersion: string;
}

export interface ReviewerList {
  reviewers: (Reviewer & { /** Why it cannot be used now. */ problem: string | null })[];
  tools: Awaited<ReturnType<typeof listTools>>;
}

export interface OpenedFile extends FileContent {
  oldTokens: Token[][];
  newTokens: Token[][];
  fingerprint: string;
}

interface Context {
  projectId: string;
  wt: Worktree;
  store: ReviewStore;
  review: Review;
  base: Base;
  baseError: string | null;
}

type Fields = Record<string, unknown>;

export function createApi(appVersion: string, ai = new AiReviews()) {
  const repoOf = new Map<string, Repo>();
  /** Last file list of each worktree, valid while its version does not change. */
  const listings = new Map<string, { version: string; base: Base; files: ChangedFile[] }>();

  async function findWorktree(id: string): Promise<{ repo: Repo; wt: Worktree }> {
    const projects = (await listProjects()).filter((p) => p.available);
    const known = repoOf.get(id);
    projects.sort((a, b) => Number(b.id === known?.id) - Number(a.id === known?.id));
    for (const repo of projects) {
      const worktrees = await listWorktrees(repo).catch(() => []);
      const branch = repo.branches.find((name) => branchId(repo, name) === id);
      const wt =
        worktrees.find((w) => w.id === id || (branch !== undefined && w.branch === branch && !w.missing)) ??
        (branch !== undefined ? await branchTarget(repo, branch) : undefined);
      if (!wt) continue;
      repoOf.set(id, repo);
      if (wt.missing && wt.kind === "branch") throw new HttpError(404, `The branch ${wt.branch} no longer exists.`);
      if (wt.missing) throw new HttpError(404, `The folder ${wt.path} no longer exists.`);
      return { repo, wt };
    }
    throw new HttpError(404, "We could not find that worktree. It may have been deleted.");
  }

  async function openContext(repo: Repo, wt: Worktree): Promise<Context> {
    const store = new ReviewStore(repo, wt);
    const review = await store.load();
    const { base, error } = await resolveBaseOrDefault(wt, review.base);
    return { projectId: repo.id, wt, store, review, base, baseError: error };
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
    if (wt.missing) return { ...summary, error: wt.kind === "branch" ? "The branch no longer exists." : "The folder no longer exists." };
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
      const summary: ProjectSummary = { ...project, worktrees: [], error: project.available ? null : "The repo cannot be found." };
      try {
        const worktrees = project.available ? await listWorktrees(project) : [];
        if (project.available)
          for (const name of project.branches)
            if (!worktrees.some((w) => w.branch === name)) worktrees.push(await branchTarget(project, name));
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
    // The version goes first and the review is read after it: whatever changes meanwhile is either shown or noticed later.
    const versions = await versionOf(ctx);
    const review = await ctx.store.load();
    const files = await filesAt(ctx, versions.filesVersion);
    const [branches, comments] = await Promise.all([
      listBranches(ctx.wt),
      locateComments(ctx.wt, ctx.base, review.comments, files),
    ]);
    const snippets = Object.fromEntries(
      await Promise.all(review.comments.map(async ({ id, anchor }) => [id, await highlight(anchor.path, anchor.code.join("\n"))] as const)),
    );
    const viewed: string[] = [];
    const changedSinceViewed: string[] = [];
    const marks = new Map(Object.entries(review.viewed ?? {}));
    for (const file of files) {
      const mark = marks.get(file.path);
      if (mark) (mark === (await fingerprint(ctx.wt, file)) ? viewed : changedSinceViewed).push(file.path);
    }
    return {
      viewed, changedSinceViewed,
      reviewKey: reviewKey(ctx.wt), projectId: ctx.projectId, worktree: ctx.wt, base: ctx.base, chosenBase: review.base, baseError: ctx.baseError,
      branches, files, comments, drafts: review.drafts, ai: ai.list(ctx.store), snippets, ...versions,
      version: withAi(versions.version, ctx.store),
    };
  }

  /** The screen also shows how the AI reviews go, which is not in any file. */
  const withAi = (version: string, store: ReviewStore) =>
    [version, ...ai.list(store).map((r) => `${r.reviewer}:${r.startedAt}:${r.status}`)].join("|");

  async function reviewers(): Promise<ReviewerList> {
    const tools = await listTools();
    const list = await listReviewers(tools.filter((t) => t.installed && t.id !== "local"));
    const problem = (r: Reviewer) => {
      const tool = tools.find((t) => t.id === r.tool)!;
      return tool.installed ? null : `${tool.name} is not installed.`;
    };
    return { reviewers: list.map((r) => ({ ...r, problem: problem(r) })), tools };
  }

  async function startAi(ctx: Context, body: Fields): Promise<void> {
    const ids: unknown = body.reviewers;
    if (!Array.isArray(ids) || ids.length === 0) throw new HttpError(400, "Choose at least one reviewer.");
    const focus = string(body, "focus");
    const { reviewers: all } = await reviewers();
    const chosen = [...new Set(ids)].map((id) => {
      const found = all.find((r) => r.id === id);
      if (!found) throw new HttpError(400, "That reviewer no longer exists.");
      if (found.problem) throw new HttpError(400, found.problem);
      return found;
    });
    const files = await listFiles(ctx.wt, ctx.base);
    if (files.length === 0) throw new HttpError(400, "There are no changes to review.");
    const busy = chosen.find((r) => ai.isRunning(ctx.store, r.id));
    if (busy) throw new HttpError(409, `${busy.name} is already reviewing this.`);
    ai.start({ ...ctx, files, comments: ctx.review.comments }, chosen, focus);
  }

  /** Reuses the last listing: checking the whole diff again for every file would be slow. */
  async function findFile(ctx: Context, path: string): Promise<{ file: ChangedFile; files: ChangedFile[] }> {
    let files = listings.get(ctx.wt.id);
    if (files?.base.commit !== ctx.base.commit || !files.files.some((f) => f.path === path)) {
      const { filesVersion } = await versionOf(ctx);
      files = { version: filesVersion, base: ctx.base, files: await listFiles(ctx.wt, ctx.base) };
      listings.set(ctx.wt.id, files);
    }
    const file = files.files.find((f) => f.path === path);
    if (!file) throw new HttpError(404, `"${path}" no longer has changes.`);
    return { file, files: files.files };
  }

  async function openFile(ctx: Context, path: string): Promise<FileContent> {
    return readFile(ctx.wt, ctx.base, path, (await findFile(ctx, path)).files);
  }

  async function openHighlighted(ctx: Context, path: string): Promise<OpenedFile> {
    // Taken before reading: if the file changes in between, the mark will be old instead of wrong.
    const print = await fingerprint(ctx.wt, (await findFile(ctx, path)).file);
    const content = await openFile(ctx, path);
    const [oldTokens, newTokens] = await Promise.all([
      highlight(content.file.oldPath ?? path, content.oldText ?? ""),
      highlight(path, content.newText ?? ""),
    ]);
    return { ...content, oldTokens, newTokens, fingerprint: print };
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
      throw new HttpError(409, "The code changed while you were writing. Your text is still here: check the line and save again.");
    return ctx.store.addComment(makeAnchor(path, side, start, end, lines), string(body, "body"), draftOf(body));
  }

  async function projectRoute(id: string, route: string, url: URL, body: Fields): Promise<unknown> {
    const project = (await listProjects()).find((p) => p.id === id && p.available);
    if (!project) throw new HttpError(404, "We could not find that project.");
    switch (route) {
      case "GET branches": {
        const [branches, main, location] = await Promise.all([
          listAllBranches(project), mainBranch(project.commonDir), suggestLocation(project),
        ]);
        return { branches, main, ...location } satisfies BranchList;
      }
      case "POST branches": {
        const name = string(body, "name");
        const worktree = (await listWorktrees(project)).find((w) => w.branch === name && !w.missing);
        if (worktree) return { id: worktree.id };
        const branch = await branchTarget(project, name);
        if (branch.missing) throw new HttpError(400, `The branch "${name}" does not exist.`);
        await setBranchShown(id, name, true);
        return { id: branch.id };
      }
      case "DELETE branches":
        return setBranchShown(id, url.searchParams.get("name") ?? "", false);
      case "POST worktrees": {
        const from = body.from === null ? null : string(body, "from");
        return { id: (await createWorktree(project, string(body, "branch"), from, expandHome(string(body, "path")))).id };
      }
      default:
        throw new HttpError(404, "Not found.");
    }
  }

  async function worktreeRoute(ctx: Context, method: string, rest: string[], url: URL, body: Fields): Promise<unknown> {
    const { store } = ctx;
    const [resource = "", id = "", sub = "", subId = ""] = rest;
    switch (`${method} ${resource}${id && "/:id"}${sub && `/${sub}`}${subId && "/:id"}`) {
      case "GET ":
        return state(ctx);
      case "GET version":
        return { version: withAi((await versionOf(ctx)).version, store) };
      case "GET file":
        return openHighlighted(ctx, url.searchParams.get("path") ?? "");
      case "POST terminal":
        if (ctx.wt.kind === "branch") throw new HttpError(400, "This branch has no worktree: there is no folder to open.");
        return openTerminal(ctx.wt.path);
      case "POST ai":
        return startAi(ctx, body);
      case "GET ai/:id":
        return ai.steps(store, id);
      case "DELETE ai/:id":
        return ai.clear(store, id);
      case "GET extras":
        return listExtras(oneOf({ tool: url.searchParams.get("tool") }, "tool", TOOL_IDS), ctx.wt.kind === "worktree" ? ctx.wt.path : null);
      case "PUT base": {
        const ref = body.ref === null ? null : string(body, "ref");
        if (ref !== null) await resolveBase(ctx.wt, ref);
        return store.setBase(ref);
      }
      case "PUT viewed": {
        const path = string(body, "path");
        if (body.viewed !== true) return store.setViewed(path, null);
        // Without a fingerprint, the file was marked without opening it: take it as it is now.
        const seen = typeof body.fingerprint === "string" ? body.fingerprint : await fingerprint(ctx.wt, (await findFile(ctx, path)).file);
        return store.setViewed(path, seen);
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
        return store.reply(id, "user", string(body, "body"), draftOf(body));
      case "POST comments/:id/read":
        return store.markRead(id);
      case "PATCH comments/:id/messages/:id":
        return store.editMessage(id, subId, string(body, "body"), draftOf(body));
      default:
        throw new HttpError(404, "Not found.");
    }
  }

  /**
   * `expectedKey` is the review the page is showing. If the worktree switched branches since,
   * drafts still go to the review they were written for, and other writes are refused.
   */
  return async (method: string, url: URL, input: unknown, expectedKey: string | null): Promise<unknown> => {
    const body = (input && typeof input === "object" ? input : {}) as Fields;
    const [, , root, id, ...rest] = url.pathname.split("/");
    switch (`${method} ${root}${id ? "/:id" : ""}${rest.length ? "/…" : ""}`) {
      case "GET health":
        return { version: appVersion, pid: process.pid };
      case "GET projects":
        return projects();
      case "GET reviewers":
        return reviewers();
      case "POST reviewers":
        return addReviewer(body as unknown as ReviewerInput); // it checks what it gets
      case "PUT reviewers/:id":
        return updateReviewer(id!, body as Partial<ReviewerInput>);
      case "DELETE reviewers/:id":
        ai.forget(id!);
        return removeReviewer(id!);
      case "GET local-servers":
        return findLocalServers();
      case "GET local-models":
        return listLocalModels(checkedUrl(url.searchParams.get("url") ?? ""));
      case "POST pick-folder":
        return pickFolder();
      case "POST projects":
        return addProject(string(body, "path"));
      case "DELETE projects/:id":
        return removeProject(id!);
      case "GET prefs":
        return getPrefs();
      case "PUT prefs":
        return setPrefs(parsePrefs(body));
    }
    if (root === "tools" && rest.join("/") === "login") {
      const tool = oneOf({ tool: id }, "tool", TOOL_IDS);
      if (method === "POST") return login(tool);
      if (method === "DELETE") return cancelLogin(tool);
    }
    if (root === "projects" && id) return projectRoute(id, `${method} ${rest.join("/")}`, url, body);
    if (root !== "wt" || !id) throw new HttpError(404, "Not found.");
    const { repo, wt } = await findWorktree(id);
    if (expectedKey !== null && method !== "GET" && expectedKey !== reviewKey(wt)) {
      if (!/^(branch|worktree):./.test(expectedKey)) throw new HttpError(400, "Invalid review.");
      if (method === "PUT" && rest[0] === "drafts") return saveDraft(new ReviewStore(repo, wt, expectedKey), body);
      throw new HttpError(409, "The worktree switched branches. Your text was kept as a draft on the previous branch.");
    }
    return worktreeRoute(await openContext(repo, wt), method, rest, url, body);
  };
}

function parsePrefs(body: Fields): Partial<Prefs> {
  const prefs: Partial<Prefs> = {};
  if (body.view !== undefined) prefs.view = oneOf(body, "view", ["unified", "split"]);
  if (body.aiSide !== undefined) prefs.aiSide = oneOf(body, "aiSide", ["right", "bottom"]);
  for (const name of ["sidebarWidth", "filesWidth", "aiWidth", "aiHeight"] as const) {
    const value = body[name];
    if (value === undefined) continue;
    if (typeof value !== "number" || !(value >= 100 && value <= 2_000)) throw new HttpError(400, `"${name}" is not a valid size.`);
    prefs[name] = value;
  }
  for (const name of ["sidebarCollapsed", "filesCollapsed", "aiOpen"] as const) {
    const value = body[name];
    if (value === undefined) continue;
    if (typeof value !== "boolean") throw new HttpError(400, `"${name}" must be true or false.`);
    prefs[name] = value;
  }
  return prefs;
}

/** The draft that the text being sent was written in, if any. */
const draftOf = (body: Fields) => (body.draft === undefined ? undefined : string(body, "draft"));

function saveDraft(store: ReviewStore, body: Fields): Promise<void> {
  return store.saveDraft({ key: string(body, "key"), body: string(body, "body"), anchor: (body.anchor ?? null) as Anchor | null });
}

function string(body: Fields, name: string): string {
  const value = body[name];
  if (typeof value !== "string") throw new HttpError(400, `"${name}" is missing.`);
  return value;
}

function oneOf<const T extends string>(body: Fields, name: string, values: readonly T[]): T {
  const value = body[name];
  if (!values.includes(value as T)) throw new HttpError(400, `"${name}" must be ${values.join(" or ")}.`);
  return value as T;
}

/** Fingerprint of everything the screen shows. Cheap enough to ask for every second or two. */
async function versionOf({ wt, store, base }: Context): Promise<{ version: string; filesVersion: string }> {
  const args = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"];
  const status = wt.kind === "branch" ? "" : await gitText(wt.path, args);
  const paths = status.split("\0").filter(Boolean).map((entry) => join(wt.path, entry.slice(3)));
  const stamp = (path: string) => lstat(path).then((s) => `${s.mtimeMs}:${s.ctimeMs}:${s.size}`, () => "-");
  const stamps: string[] = [];
  for (let i = 0; i < paths.length; i += 64) stamps.push(...(await Promise.all(paths.slice(i, i + 64).map(stamp))));
  const hash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
  const filesVersion = hash([wt.head, wt.path, reviewKey(wt), base.ref, base.commit, base.reason, status, ...stamps]);
  return { filesVersion, version: hash([filesVersion, await stamp(store.file)]) };
}
