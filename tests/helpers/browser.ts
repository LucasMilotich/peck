import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { build } from "vite";
import { currentWorktree } from "../../src/core/worktrees";
import { startServer, TOKEN, type TestServer } from "./server";

/** Builds the UI once per test file and opens pages against a real server. */
export async function startBrowser(tmp: string) {
  const uiDir = join(tmp, "ui");
  await build({ configFile: resolve("vite.config.ts"), logLevel: "error", build: { outDir: uiDir } });
  const browser: Browser = await chromium.launch();
  const servers: TestServer[] = [];
  const errors: Error[] = [];
  return {
    async open(dir: string | null): Promise<{ page: Page; server: TestServer; requests: string[] }> {
      const server = await startServer(uiDir);
      servers.push(server);
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on("pageerror", (e) => errors.push(e));
      const requests: string[] = [];
      page.on("request", (r) => requests.push(r.url()));
      const wt = dir && (await currentWorktree(dir)).worktree.id;
      await page.goto(`${server.url}/#token=${TOKEN}${wt ? `&wt=${wt}` : ""}`);
      return { page, server, requests };
    },
    async closePages() {
      await Promise.all(browser.contexts().map((c) => c.close()));
      await Promise.all(servers.splice(0).map((s) => s.close()));
      const [error] = errors.splice(0);
      if (error) throw error;
    },
    close: () => browser.close(),
  };
}
