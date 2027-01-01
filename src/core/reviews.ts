import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { relocate, type Anchor } from "./anchor";
import { listFiles, readBlob, readWorktreeFile, splitLines, type Base, type ChangedFile } from "./diff";
import { GitError, gitText } from "./git";
import { readJson, updateJson } from "./json-store";
import { reviewKey, shortHash, type Repo, type Worktree } from "./worktrees";

export type Author = "user" | "llm";

export interface Message {
  id: string;
  author: Author;
  /** Name of the AI that wrote it, when it is known. */
  by?: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

export interface Comment {
  id: string;
  anchor: Anchor;
  status: "open" | "resolved";
  messages: Message[];
  /** How many messages the user has seen. */
  readCount: number;
}

export interface Draft {
  /** "new:<random>", "reply:<commentId>" or "edit:<commentId>:<messageId>" */
  key: string;
  body: string;
  anchor: Anchor | null;
}

export interface Review {
  version: 1;
  key: string;
  base: string | null;
  comments: Comment[];
  drafts: Draft[];
  /** Files marked as read, with the fingerprint of what was read. */
  viewed?: Record<string, string>;
}

export interface LocatedComment extends Comment {
  path: string;
  startLine: number | null;
  endLine: number | null;
  outdated: boolean;
}

export class NotFoundError extends Error {}

const newId = () => randomBytes(4).toString("hex");

function newMessage(author: Author, body: string): Message {
  return { id: newId(), author, body: checkedBody(body), createdAt: new Date().toISOString(), editedAt: null };
}

function checkedBody(body: string): string {
  if (!body.trim()) throw new Error("The comment is empty.");
  return body.trimEnd();
}

export class ReviewStore {
  readonly file: string;
  private readonly empty: Review;

  constructor(repo: Repo, wt: Worktree, key = reviewKey(wt)) {
    this.file = join(repo.commonDir, "local-review", "reviews", `${shortHash(key)}.json`);
    this.empty = { version: 1, key, base: null, comments: [], drafts: [] };
  }

  load(): Promise<Review> {
    return readJson(this.file, this.empty);
  }

  async setBase(ref: string | null): Promise<void> {
    await this.update((r) => ({ ...r, base: ref }));
  }

  /** `draft` is the key of the draft it was written in: it goes away in the same step, so it cannot come back. */
  async addComment(anchor: Anchor, body: string, draft?: string): Promise<Comment> {
    const comment: Comment = { id: newId(), anchor, status: "open", messages: [newMessage("user", body)], readCount: 1 };
    await this.update((r) => ({ ...r, comments: [...r.comments, comment], drafts: without(r.drafts, draft) }));
    return comment;
  }

  /** Adds comments of an AI, all at once. They start as unread. */
  async addLlmComments(items: { anchor: Anchor; body: string }[], by?: string): Promise<Comment[]> {
    const added = items.map(({ anchor, body }): Comment => ({
      id: newId(), anchor, status: "open", messages: [{ ...newMessage("llm", body), ...(by && { by }) }], readCount: 0,
    }));
    if (added.length) await this.update((r) => ({ ...r, comments: [...r.comments, ...added] }));
    return added;
  }

  async reply(commentId: string, author: Author, body: string, draft?: string): Promise<Comment> {
    const message = newMessage(author, body);
    return this.change(commentId, (c) => {
      const messages = [...c.messages, message];
      return { ...c, messages, readCount: author === "user" ? messages.length : c.readCount };
    }, draft);
  }

  async editMessage(commentId: string, messageId: string, body: string, draft?: string): Promise<Comment> {
    const text = checkedBody(body);
    return this.change(commentId, (c) => {
      const message = c.messages.find((m) => m.id === messageId);
      if (!message) throw new NotFoundError(`The message "${messageId}" does not exist.`);
      if (message.author !== "user") throw new Error("You can only edit your own messages.");
      const edited = { ...message, body: text, editedAt: new Date().toISOString() };
      return { ...c, messages: c.messages.map((m) => (m === message ? edited : m)) };
    }, draft);
  }

  setStatus(commentId: string, status: Comment["status"]): Promise<Comment> {
    return this.change(commentId, (c) => ({ ...c, status }));
  }

  async markRead(commentId: string): Promise<void> {
    await this.change(commentId, (c) => ({ ...c, readCount: c.messages.length }));
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.update((r) => {
      const { id } = findComment(r, commentId);
      return {
        ...r,
        comments: r.comments.filter((c) => c.id !== id),
        drafts: r.drafts.filter((d) => d.key !== `reply:${id}` && !d.key.startsWith(`edit:${id}:`)),
      };
    });
  }

  async saveDraft(draft: Draft): Promise<void> {
    await this.update((r) => {
      const others = without(r.drafts, draft.key);
      return { ...r, drafts: draft.body.trim() ? [...others, draft] : others };
    });
  }

  /** `fingerprint` null removes the mark. */
  async setViewed(path: string, fingerprint: string | null): Promise<void> {
    await this.update((r) => {
      const viewed = new Map(Object.entries(r.viewed ?? {}));
      if (fingerprint === null) viewed.delete(path);
      else viewed.set(path, fingerprint);
      return { ...r, viewed: Object.fromEntries(viewed) };
    });
  }

  private update(fn: (r: Review) => Review): Promise<Review> {
    return updateJson(this.file, this.empty, fn);
  }

  private async change(commentId: string, fn: (c: Comment) => Comment, draft?: string): Promise<Comment> {
    let changed: Comment | undefined;
    await this.update((r) => {
      const target = findComment(r, commentId);
      changed = fn(target);
      return { ...r, comments: r.comments.map((c) => (c === target ? changed! : c)), drafts: without(r.drafts, draft) };
    });
    return changed!;
  }
}

const without = (drafts: Draft[], key: string | undefined) => drafts.filter((d) => d.key !== key);

function findComment(review: Review, idOrPrefix: string): Comment {
  if (idOrPrefix.length < 4) throw new Error("Use at least 4 characters of the comment id.");
  const matches = review.comments.filter((c) => c.id.startsWith(idOrPrefix));
  if (matches.length > 1) throw new Error(`More than one comment starts with "${idOrPrefix}". Use the full id.`);
  if (!matches[0]) throw new NotFoundError(`There is no comment "${idOrPrefix}" on this branch.`);
  return matches[0];
}

/** Finds the current place of each comment. `files` avoids listing the diff again. */
export async function locateComments(wt: Worktree, base: Base, comments: Comment[], files?: ChangedFile[]): Promise<LocatedComment[]> {
  if (comments.length === 0) return [];
  const changed = files ?? (await listFiles(wt, base));
  const cache = new Map<string, Promise<string[]>>();
  const linesOf = (key: string, load: () => Promise<string[]>) => {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key)!;
  };
  return Promise.all(
    comments.map(async (c) => {
      const { path: original, side } = c.anchor;
      const file = changed.find((f) => f.path === original) ?? changed.find((f) => f.oldPath === original);
      const path = file?.path ?? original;
      const lines = await linesOf(`${side}:${path}`, () =>
        side === "old" ? committedLines(wt, base.commit, file?.oldPath ?? path) : wt.kind === "branch" ? committedLines(wt, wt.head!, path) : worktreeLines(wt, path),
      );
      const found = relocate(c.anchor, lines);
      return { ...c, path, startLine: found?.startLine ?? null, endLine: found?.endLine ?? null, outdated: !found };
    }),
  );
}

const toLines = (content: Buffer | "large" | null) => (content && content !== "large" ? splitLines(content.toString("utf8")) : []);

/** A file that cannot be read has no lines: one bad file must not hide every other comment. */
async function worktreeLines(wt: Worktree, path: string): Promise<string[]> {
  return toLines(await readWorktreeFile(wt, path).catch(() => null));
}

async function committedLines(wt: Worktree, commit: string, path: string): Promise<string[]> {
  try {
    const sha = (await gitText(wt.path, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${commit}:${path}`])).trim();
    return toLines(await readBlob(wt, sha));
  } catch (e) {
    if (e instanceof GitError) return [];
    throw e;
  }
}
