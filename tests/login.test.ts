import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cancelLogin, login, needsLogin } from "../src/server/login";
import { tempDir } from "./helpers/repo";

let dir: string;
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

async function fake(name: string, script: string): Promise<void> {
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, name), `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(join(dir, "asked"))}, process.argv.slice(2).join(" ") + "\\n");\n${script}\n`);
  await chmod(join(bin, name), 0o755);
  vi.stubEnv("PATH", [bin, "/usr/bin", "/bin"].join(delimiter));
}
const asked = () => readFile(join(dir, "asked"), "utf8").catch(() => "");

test.each([
  "Claude Code failed: Failed to authenticate: OAuth session expired and could not be refreshed",
  "Claude Code failed: Not logged in · Please run /login",
  "Codex failed: Error: Not logged in. Run `codex login` or set CODEX_API_KEY.",
  "Codex failed: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header",
])("knows that the session is missing: %s", (error) => {
  expect(needsLogin("claude", error)).toBe(true);
  expect(needsLogin("codex", error)).toBe(true);
  expect(needsLogin("gemini", error)).toBe(false); // it has no command for it
});

test("other failures are not about the session", () => {
  for (const error of ["Stopped.", "Codex failed: The 'x' model is not supported", "Claude Code failed: cannot read src/login/a.ts"]) expect(needsLogin("claude", error)).toBe(false);
});

test("each tool signs in with its own command, only once at a time", async () => {
  await fake("claude", "setTimeout(() => {}, 200)");
  await Promise.all([login("claude"), login("claude")]);
  expect(await asked()).toBe("auth login\n");
  await fake("codex", "");
  await login("codex");
  expect(await asked()).toBe("auth login\nlogin\n");
});

test("says why it could not sign in", async () => {
  await fake("claude", `console.error("Login failed: denied"); process.exit(1)`);
  await expect(login("claude")).rejects.toThrow("Login failed: denied");
  await expect(login("gemini")).rejects.toThrow("Gemini CLI");
});

test("can be cancelled, and tried again", async () => {
  await fake("claude", `process.on("exit", () => fs.writeFileSync(${JSON.stringify(join(dir, "ended"))}, "")); process.on("SIGTERM", () => process.exit(1)); setTimeout(() => {}, 60_000)`);
  const waiting = login("claude");
  waiting.catch(() => {});
  await expect.poll(asked, { timeout: 5_000 }).toBe("auth login\n");
  cancelLogin("claude");
  await expect(waiting).rejects.toThrow("cancelled");
  await expect.poll(() => existsSync(join(dir, "ended")), { timeout: 5_000 }).toBe(true);
  await fake("claude", "");
  await login("claude");
});
