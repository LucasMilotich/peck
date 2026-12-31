import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { askLocal } from "../src/server/local-llm";

let server: http.Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function serve(answer: (req: IncomingMessage, res: ServerResponse, body: any) => void): Promise<string> {
  server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    answer(req, res, text && JSON.parse(text));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const never = () => new AbortController().signal;
const says = (content: string) => JSON.stringify({ choices: [{ message: { role: "assistant", content } }] });

test.each(["", "/", "/v1", "/v1/"])("asks the server at its address ending in %j", async (end) => {
  const seen: unknown[] = [];
  const url = await serve((req, res, body) => { seen.push([req.method, req.url, body]); res.end(says("ñandú")); });
  expect(await askLocal(url + end, "qwen", "hi", never())).toBe("ñandú");
  expect(seen).toEqual([["POST", "/v1/chat/completions", { model: "qwen", messages: [{ role: "user", content: "hi" }], stream: false }]]);
});

test.each([
  ['{"error":{"message":"model qwen not found"}}', "model qwen not found"],
  ['{"error":"no such model"}', "no such model"],
  ["<h1>Oops</h1>", "404"],
])("says why the server refused: %s", async (body, message) => {
  const url = await serve((_, res) => { res.statusCode = 404; res.end(body); });
  await expect(askLocal(url, "qwen", "hi", never())).rejects.toThrow(message);
});

test("says that the server is off", async () => {
  const url = await serve(() => {});
  await new Promise((r) => server!.close(r));
  await expect(askLocal(url, "qwen", "hi", never())).rejects.toThrow(`Could not reach ${url}`);
});

test("does not send the code elsewhere if the server says so", async () => {
  let calls = 0;
  const url = await serve((_, res) => { calls++; res.writeHead(307, { location: "/other" }).end(); });
  await expect(askLocal(url, "qwen", "hi", never())).rejects.toThrow("307");
  expect(calls).toBe(1);
});

test("an answer in another format is an error", async () => {
  const url = await serve((_, res) => res.end('{"hello":1}'));
  await expect(askLocal(url, "qwen", "hi", never())).rejects.toThrow("not understand");
});

test("can be stopped, takes a limited time and a limited size", async () => {
  const slow = await serve(() => {});
  const abort = new AbortController();
  const stopped = askLocal(slow, "qwen", "hi", abort.signal);
  setTimeout(() => abort.abort(), 50);
  await expect(stopped).rejects.toThrow("Stopped.");
  await expect(askLocal(slow, "qwen", "hi", never(), 50)).rejects.toThrow("took more than");
  server!.closeAllConnections();
  const long = await serve((_, res) => res.end("a".repeat(5_000_001)));
  await expect(askLocal(long, "qwen", "hi", never())).rejects.toThrow("too much");
});
