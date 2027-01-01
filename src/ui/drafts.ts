import { createContext, use, useCallback, useSyncExternalStore } from "react";
import type { Anchor } from "../core/anchor";
import type { Draft } from "../core/reviews";
import { call } from "./api";

const SAVE_DELAY_MS = 400;

export interface DraftView {
  key: string;
  anchor: Anchor | null;
  open: boolean;
}

export const newKey = () => `new:${crypto.randomUUID()}`;
export const replyKey = (commentId: string) => `reply:${commentId}`;
export const editKey = (commentId: string, messageId: string) => `edit:${commentId}:${messageId}`;

/** Texts being written in one review. Kept outside React so that typing does not re-render the diff. */
export class DraftStore {
  private readonly bodies = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Drafts whose last change is not on disk yet, with the number of that change. */
  private readonly unsaved = new Map<string, number>();
  private readonly failed = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private views: readonly DraftView[];
  private queue: Promise<unknown> = Promise.resolve();
  private changes = 0;
  /** Draft whose editor should take the focus when it appears. */
  focus: string | null = null;

  private constructor(readonly wt: string, readonly reviewKey: string, saved: Draft[]) {
    for (const d of saved) this.bodies.set(d.key, d.body);
    this.views = saved.map((d) => ({ key: d.key, anchor: d.anchor, open: true }));
  }

  private static readonly stores = new Map<string, DraftStore>();
  /** One per review while the page is open, so that coming back to a review finds its latest texts. */
  static for(wt: string, reviewKey: string, saved: Draft[]): DraftStore {
    const id = `${wt} ${reviewKey}`;
    const store = this.stores.get(id) ?? new DraftStore(wt, reviewKey, saved);
    this.stores.set(id, store);
    return store;
  }
  static flushAll = (): void => {
    for (const store of this.stores.values()) store.flush();
  };
  static hasFailed = (): boolean => [...this.stores.values()].some((s) => s.failed.size > 0);

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  list = () => this.views;
  body = (key: string) => this.bodies.get(key) ?? "";
  isFailed = (key: string) => this.failed.has(key);

  open(key: string, anchor: Anchor | null, initial = ""): void {
    this.focus = key;
    const known = this.views.find((v) => v.key === key);
    if (!known && initial) this.bodies.set(key, initial);
    const view = { key, anchor: known?.anchor ?? anchor, open: true };
    this.views = known ? this.views.map((v) => (v === known ? view : v)) : [...this.views, view];
    this.notify();
  }

  write(key: string, body: string): void {
    this.bodies.set(key, body);
    this.unsaved.set(key, ++this.changes);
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
    this.views = this.views.filter((v) => v.key !== key);
    if (hadText) {
      this.unsaved.set(key, ++this.changes);
      this.save(key);
    }
    this.notify();
  }

  /** Saves everything that is still waiting, e.g. because the page is closing. */
  flush = (): void => {
    for (const key of [...this.unsaved.keys()]) this.save(key, true);
  };

  /** Waits for what is being saved, so that it does not arrive after the text is sent. */
  settle(key: string): Promise<unknown> {
    if (this.timers.has(key)) this.save(key);
    return this.queue;
  }

  /** Tries again what could not be saved. Called whenever the server answers. */
  retry(): void {
    for (const key of this.failed) this.save(key);
  }

  /** One at a time, so that an older text never overwrites a newer one. */
  private save(key: string, keepalive = false): void {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    const put = async () => {
      const change = this.unsaved.get(key);
      if (change === undefined) return;
      const draft: Draft = { key, body: this.body(key), anchor: this.views.find((v) => v.key === key)?.anchor ?? null };
      try {
        await call("PUT", `/wt/${this.wt}/drafts`, draft, { reviewKey: this.reviewKey, keepalive });
        if (this.unsaved.get(key) === change) this.unsaved.delete(key);
        this.failed.delete(key);
      } catch {
        this.failed.add(key);
      }
      this.notify();
    };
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

/** True while the last attempt to save this draft failed. */
export function useDraftFailed(key: string): boolean {
  const { drafts } = useReview();
  return useSyncExternalStore(drafts.subscribe, useCallback(() => drafts.isFailed(key), [drafts, key]));
}
