import http from "node:http";
import https from "node:https";
import { excerpt, MAX_OUTPUT, TIMEOUT_MS } from "./tools";

/**
 * Asks a server that speaks like OpenAI, as Ollama and LM Studio do.
 * Without `fetch`, which gives up after 5 minutes: a model on this computer can need more.
 */
export async function askLocal(address: string, model: string, prompt: string, signal: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<string> {
  const url = new URL(address);
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1/chat/completions`;
  const { status, text } = await post(url, address, { model, messages: [{ role: "user", content: prompt }], stream: false }, signal, timeoutMs);
  const answer = parse(text);
  if (status !== 200) {
    const { error } = answer;
    const reason = typeof error === "string" ? error : (error as { message?: unknown } | undefined)?.message;
    throw new Error(`${address} answered with an error (${status})${typeof reason === "string" ? `: ${excerpt(reason)}` : "."}`);
  }
  const content = (answer.choices as { message?: { content?: unknown } }[] | undefined)?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error(`We do not understand what ${address} answered. Is it compatible with OpenAI?`);
  return content;
}

function parse(text: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

function post(url: URL, address: string, body: unknown, signal: AbortSignal, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stopped."));
    const data = Buffer.from(JSON.stringify(body));
    const { request } = url.protocol === "https:" ? https : http;
    const req = request(url, { method: "POST", headers: { "content-type": "application/json", "content-length": data.length } }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
        if (text.length > MAX_OUTPUT) stop("The local server answered too much.");
      });
      res.on("error", fail);
      res.on("end", () => {
        done();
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
    const timer = setTimeout(() => stop(`The local server took more than ${timeoutMs / 60_000} minutes.`), timeoutMs);
    signal.addEventListener("abort", onAbort);
    req.on("error", fail);
    req.end(data);
  });
}
