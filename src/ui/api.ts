import { useEffect, useRef } from "react";

const TOKEN_KEY = "local-review-token";

export class ApiError extends Error {
  /** Status 0 means the server did not answer. */
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The CLI passes the token and worktree in the URL hash, which never reaches the server. */
export function readLaunchParams(): string | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get("token");
  if (token) localStorage.setItem(TOKEN_KEY, token);
  const wt = params.get("wt");
  rememberWorktree(wt);
  return wt;
}

export function rememberWorktree(wt: string | null): void {
  history.replaceState(null, "", wt ? `#wt=${wt}` : location.pathname);
}

export async function call<T>(method: string, path: string, body?: unknown, opts: { reviewKey?: string; keepalive?: boolean } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      keepalive: opts.keepalive ?? false,
      headers: {
        "x-review-token": localStorage.getItem(TOKEN_KEY) ?? "",
        ...(opts.reviewKey !== undefined && { "x-review-key": encodeURIComponent(opts.reviewKey) }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "The app is not responding. Run review in the terminal to open it again.");
  }
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Error ${res.status}`);
  return data as T;
}

/** Runs `task` now and again `ms` after each run ends, only while the tab is visible. */
export function usePolling(task: () => Promise<void>, ms: number): void {
  const latest = useRef(task);
  latest.current = task;
  useEffect(() => {
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (running || stopped) return;
      clearTimeout(timer);
      if (document.hidden) return;
      running = true;
      await latest.current().catch(() => {});
      running = false;
      if (!stopped) timer = setTimeout(run, ms);
    };
    const onVisible = () => void run();
    document.addEventListener("visibilitychange", onVisible);
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ms]);
}
