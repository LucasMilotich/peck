import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer } from "../../src/server/http";

export const TOKEN = "t".repeat(64);

export interface TestServer {
  url: string;
  port: number;
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
}

export async function startServer(uiDir: string): Promise<TestServer> {
  const server: Server = createServer({ token: TOKEN, uiDir, version: "test" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    port,
    async call(method, path, body, headers = {}) {
      const res = await fetch(url + path, {
        method,
        headers: { "x-review-token": TOKEN, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
