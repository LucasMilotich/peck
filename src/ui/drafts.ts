import { createContext, use, useCallback, useSyncExternalStore } from "react";
import type { Anchor, Side } from "../core/anchor";
import type { Draft } from "../core/reviews";
import { call } from "./api";

const SAVE_DELAY_MS = 400;

export interface DraftView {
  key: string;
  anchor: Anchor | null;
  open: boolean;
}

export const newKey = (path: string, side: Side, start: number, end: number) => `new:${path}:${side}:${start}-${end}`;
export const replyKey = (commentId: string) => `reply:${commentId}`;

/** Texts being written in one worktree. Kept outside React so that typing does not re-render the diff. */
export class DraftStore {
  private readonly bodies = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  private views: readonly DraftView[];
  private queue: Promise<unknown> = Promise.resolve();
  /** Draft whose editor should take the focus when it appears. */
  focus: string | null = null;

  constructor(private readonly wt: string, saved: Draft[]) {
    for (const d of saved) this.bodies.set(d.key, d.body);
    this.views = saved.map((d) => ({ key: d.key, anchor: d.anchor, open: true }));
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  list = () => this.views;
  body = (key: string) => this.bodies.get(key) ?? "";

  open(key: string, anchor: Anchor | null): void {
    this.focus = key;
    const others = this.views.filter((v) => v.key !== key);
    this.views = [...others, { key, anchor: this.views.find((v) => v.key === key)?.anchor ?? anchor, open: true }];
    this.notify();
  }

  write(key: string, body: string): void {
    this.bodies.set(key, body);
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => this.save(key), SAVE_DELAY_MS));
    this.notify();
  }

  /** Hides the editor. The text stays, if there is any. */
  close(key: string): void {
    if (!this.body(key).trim()) return this.discard(key);
    this.views = this.views.map((v) => (v.key === key ? { ...v, open: false } : v));
    this.notify();
  }

  discard(key: string): void {
    const hadText = this.bodies.delete(key);
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.views = this.views.filter((v) => v.key !== key);
    if (hadText) this.send({ key, body: "", anchor: null });
    this.notify();
  }

  /** Saves what is still waiting, e.g. because the page is closing. */
  flush = (): void => {
    for (const key of [...this.timers.keys()]) this.save(key, true);
  };

  private save(key: string, keepalive = false): void {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.send({ key, body: this.body(key), anchor: this.views.find((v) => v.key === key)?.anchor ?? null }, keepalive);
  }

  /** One at a time, so that an older text never overwrites a newer one. */
  private send(draft: Draft, keepalive = false): void {
    const put = () => call("PUT", `/wt/${this.wt}/drafts`, draft, keepalive).catch(() => {});
    if (keepalive) void put();
    else this.queue = this.queue.then(put);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export interface Review {
  wt: string;
  drafts: DraftStore;
  reload(): Promise<void>;
  /** The user saw new replies, or the counters in the sidebar changed. */
  onChanged(): void;
}

export const ReviewContext = createContext<Review | null>(null);
export const useReview = () => use(ReviewContext)!;

export function useDrafts(): readonly DraftView[] {
  const { drafts } = useReview();
  return useSyncExternalStore(drafts.subscribe, drafts.list);
}

export function useDraftBody(key: string): string {
  const { drafts } = useReview();
  return useSyncExternalStore(drafts.subscribe, useCallback(() => drafts.body(key), [drafts, key]));
}
