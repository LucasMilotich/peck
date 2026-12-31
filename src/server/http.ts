import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { GitError } from "../core/git";
import { NotFoundError } from "../core/reviews";
import { AiReviews } from "./ai-review";
import { createApi, HttpError } from "./api";
import { cancelLogins } from "./login";

const MAX_BODY = 1_048_576;
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

export function createServer(opts: { token: string; uiDir: string; version: string }): http.Server {
  const ai = new AiReviews();
  const api = createApi(opts.version, ai);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    checkOrigin(req);
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return serveStatic(opts.uiDir, req, res);
    if (!sameSecret(String(req.headers["x-review-token"] ?? ""), opts.token)) throw new HttpError(401, "The token is missing. Open the app with the review command.");
    const body = await readBody(req);
    const key = req.headers["x-review-key"];
    const result = await api(req.method ?? "GET", url, body, typeof key === "string" ? decode(key) : null);
    send(res, 200, "application/json", JSON.stringify(result ?? null));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = statusOf(e);
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, "application/json", JSON.stringify({ error: (e as Error).message }));
      else res.destroy();
    });
  });
  return server.on("close", () => {
    ai.stopAll();
    cancelLogins();
  });
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": type }).end(body);
}

/** Plain errors carry messages meant for the user; git and system errors are unexpected. */
function statusOf(e: unknown): number {
  if (e instanceof HttpError) return e.status;
  if (e instanceof NotFoundError) return 404;
  if (e instanceof GitError || (e as NodeJS.ErrnoException).code || (e as Error).constructor !== Error) return 500;
  return 400;
}

/** Stops other websites from reaching the server, directly or through DNS rebinding. */
function checkOrigin(req: IncomingMessage): void {
  const port = req.socket.localPort;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host ?? "")) throw new HttpError(403, "Host not allowed.");
  const { origin } = req.headers;
  if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) throw new HttpError(403, "Origin not allowed.");
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "Invalid header.");
  }
}

function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk); // keep draining so the client gets the answer
  }
  if (size > MAX_BODY) throw new HttpError(413, "The text is too long.");
  if (size === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

async function serveStatic(uiDir: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const path = decodeURIComponent((req.url ?? "/").split(/[?#]/)[0]!);
    const file = normalize(join(uiDir, path === "/" ? "index.html" : path));
    if (!file.startsWith(uiDir + sep)) throw new Error("outside");
    send(res, 200, MIME[extname(file)] ?? "application/octet-stream", await readFile(file));
  } catch {
    throw new HttpError(404, "Not found.");
  }
}
