import http from "node:http";
import https from "node:https";
import { errorText, pieceReader, type OnStep } from "./progress";
import { MAX_OUTPUT, TIMEOUT_MS } from "./tools";

export interface LocalServer {
  name: string;
  url: string;
}

/** Where the usual servers are when nobody changed their settings. */
export const KNOWN_SERVERS: LocalServer[] = [
  { name: "Ollama", url: "http://localhost:11434" },
  { name: "LM Studio", url: "http://localhost:1234" },
];
const LIST_TIMEOUT_MS = 5_000;

/** The known servers that are on now. */
export async function findLocalServers(known = KNOWN_SERVERS): Promise<LocalServer[]> {
  const on = await Promise.all(known.map((s) => listLocalModels(s.url).then(() => true, () => false)));
  return known.filter((_, i) => on[i]);
}

/** The models that a server has, without those that only turn text into numbers. */
export async function listLocalModels(address: string, timeoutMs = LIST_TIMEOUT_MS): Promise<string[]> {
  const { data } = await ask(address, "models", null, new AbortController().signal, timeoutMs);
  const ids = data === null ? [] : Array.isArray(data) ? data.map((m: { id?: unknown } | null) => m?.id) : [undefined]; // Ollama says null when it has none
  if (!ids.every((id) => typeof id === "string")) throw notUnderstood(address);
  return ids.filter((id) => !/embed/i.test(id)).sort();
}

/**
 * Asks a server that speaks like OpenAI, as Ollama and LM Studio do.
 * Without `fetch`, which gives up after 5 minutes: a model on this computer can need more.
 */
export async function askLocal(address: string, model: string, prompt: string, signal: AbortSignal, timeoutMs = TIMEOUT_MS, onStep: OnStep = () => {}): Promise<string> {
  onStep("Reading the changes");
  const pieces = pieceReader(onStep);
  const answer = await ask(address, "chat/completions", { model, messages: [{ role: "user", content: prompt }], stream: true }, signal, timeoutMs, pieces.line);
  if (pieces.content) return pieces.content;
  // Some servers only answer whole.
  const content = (answer.choices as { message?: { content?: unknown } }[] | undefined)?.[0]?.message?.content;
  if (typeof content !== "string") throw notUnderstood(address);
  return content;
}

/** Null if a server failed for another reason. Each one says it in its own way, and some say how many tokens were sent and fit. */
export function tooLong(error: string): { sent?: number; max?: number } | null {
  if (!/too long|too many tokens|context[ _](length|size|window)/i.test(error)) return null;
  const counts = (error.replace(/(\d),(?=\d{3})/g, "$1").match(/(?<![:.\d])\d{3,}(?= tokens| max|\))/g) ?? []).map(Number);
  return counts.length === 2 ? { sent: Math.max(...counts), max: Math.min(...counts) } : {};
}

const notUnderstood = (address: string) => new Error(`We do not understand what ${address} answered. Is it compatible with OpenAI?`);

/** Null as the body to only read. `onLine` gets the lines of an answer that comes in pieces, which is then empty here. */
async function ask(address: string, path: string, body: unknown, signal: AbortSignal, timeoutMs: number, onLine?: (line: string) => void): Promise<Record<string, unknown>> {
  const url = new URL(address);
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1/${path}`;
  const { status, text } = await send(url, address, body, signal, timeoutMs, onLine);
  const answer = parse(text);
  if (status !== 200) {
    const reason = errorText(answer.error);
    throw new Error(`${address} answered with an error (${status})${reason === null ? "." : `: ${reason}`}`);
  }
  return answer;
}

function parse(text: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

function send(url: URL, address: string, body: unknown, signal: AbortSignal, timeoutMs: number, onLine?: (line: string) => void): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stopped."));
    const data = body === null ? null : Buffer.from(JSON.stringify(body));
    const { request } = url.protocol === "https:" ? https : http;
    const req = request(url, data ? { method: "POST", headers: { "content-type": "application/json", "content-length": data.length } } : {}, (res) => {
      let text = "";
      const inPieces = onLine && res.statusCode === 200 && res.headers["content-type"]?.startsWith("text/event-stream");
      let received = 0;
      res.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
        received += chunk.length;
        if (inPieces) {
          const lines = text.split("\n");
          text = lines.pop()!;
          try {
            lines.forEach((line) => onLine(line));
          } catch (e) {
            return stop(`${address} answered with an error: ${(e as Error).message}`);
          }
        }
        // Each piece of a few letters brings hundreds of characters around it.
        if (received > MAX_OUTPUT * (inPieces ? 20 : 1)) stop("The local server answered too much.");
      });
      res.on("error", fail);
      res.on("end", () => {
        done();
        if (inPieces) text = "";
        resolve({ status: res.statusCode ?? 0, text });
      });
    });
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const stop = (reason: string) => {
      done();
      reject(new Error(reason));
      req.destroy();
    };
    const fail = (e: Error) => stop(`Could not reach ${address}: ${e.message || (e as NodeJS.ErrnoException).code}`);
    const onAbort = () => stop("Stopped.");
    const timer = setTimeout(() => stop(`The local server took more than ${timeoutMs < 60_000 ? `${timeoutMs / 1_000} seconds` : `${timeoutMs / 60_000} minutes`}.`), timeoutMs);
    signal.addEventListener("abort", onAbort);
    req.on("error", fail);
    req.end(data ?? undefined);
  });
}
