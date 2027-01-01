import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { askLocal, findLocalServers, listLocalModels, tooLong } from "../src/server/local-llm";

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
  expect(seen).toEqual([["POST", "/v1/chat/completions", { model: "qwen", messages: [{ role: "user", content: "hi" }], stream: true }]]);
});

const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const delta = (fields: object) => ({ choices: [{ delta: fields }] });

test("tells how it goes while the answer arrives, even if it is cut anywhere", async () => {
  const text = Buffer.from(sse(delta({ role: "assistant", reasoning_content: "hmm" }), delta({ content: "ñan" }), delta({ content: "dú" }), delta({}), "[DONE]"));
  const url = await serve(async (_, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < text.length; i += 7) { res.write(text.subarray(i, i + 7)); await new Promise((r) => setImmediate(r)); }
    res.end();
  });
  const steps: [string, string | undefined][] = [];
  expect(await askLocal(url, "qwen", "hi", never(), undefined, (step, key) => steps.push([step, key]))).toBe("ñandú");
  expect(steps).toEqual([["Reading the changes", undefined], ["Thinking · 3 characters", "thinking"], ["Writing its comments · 3 characters", "writing"], ["Writing its comments · 5 characters", "writing"]]);
});

test("an error that comes in the middle of the answer is explained", async () => {
  const url = await serve((_, res) => { res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: error\n${sse({ error: { message: "Prompt is too long" } })}`); });
  await expect(askLocal(url, "qwen", "hi", never())).rejects.toThrow("Prompt is too long");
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

const models = (...ids: string[]) => JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) });

test.each(["", "/v1/"])("lists the models of the server at its address ending in %j", async (end) => {
  const seen: unknown[] = [];
  const url = await serve((req, res) => { seen.push([req.method, req.url]); res.end(models("qwen", "gemma")); });
  expect(await listLocalModels(url + end)).toEqual(["gemma", "qwen"]);
  expect(seen).toEqual([["GET", "/v1/models"]]);
});

test("leaves out the models that cannot write", async () => {
  const url = await serve((_, res) => res.end(models("qwen", "text-embedding-nomic-embed-text-v1.5")));
  expect(await listLocalModels(url)).toEqual(["qwen"]);
});

test.each(['{"hello":1}', '{"data":[{"name":"x"}]}', "<h1>Hi</h1>"])("a list of models in another format is an error: %s", async (body) => {
  const url = await serve((_, res) => res.end(body));
  await expect(listLocalModels(url)).rejects.toThrow("not understand");
});

test("does not wait long for the models", async () => {
  const url = await serve(() => {});
  await expect(listLocalModels(url, 50)).rejects.toThrow("took more than");
});

test("finds only the servers that answer, even with no models yet", async () => {
  const url = await serve((_, res) => res.end('{"object":"list","data":null}')); // as Ollama does when it has none
  expect(await findLocalServers([{ name: "Off", url: "http://127.0.0.1:1" }, { name: "Ollama", url }])).toEqual([{ name: "Ollama", url }]);
});

test.each([
  ["http://localhost:1234 answered with an error: Prompt is too long: 47950 tokens > 32768 maximum context length", { sent: 47950, max: 32768 }],
  ["This model's maximum context length is 8,192 tokens. However, your messages resulted in 9,500 tokens.", { sent: 9500, max: 8192 }],
  ["request (9000 tokens) exceeds the available context size (4096 tokens)", { sent: 9000, max: 4096 }],
  ["http://localhost:1234 answered with an error (400): context_length_exceeded", {}],
  ["http://localhost:1234 answered with an error (404): model qwen not found", null],
  ["Failed to load the model: not enough memory", null],
])("knows when the prompt was too long: %s", (message, expected) => {
  expect(tooLong(message)).toEqual(expected);
});
