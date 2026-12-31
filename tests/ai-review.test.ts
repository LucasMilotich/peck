import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addProject } from "../src/core/config";
import { currentWorktree } from "../src/core/worktrees";
import { answer, fakeAgent } from "./helpers/agent";
import { makeRepo, type TestRepo } from "./helpers/repo";
import { startServer, type TestServer } from "./helpers/server";

let repo: TestRepo;
let server: TestServer;
let wt: string;
let dir: string;
beforeEach(async () => {
  repo = await makeRepo();
  dir = join(repo.dir, "..");
  vi.stubEnv("LOCAL_REVIEW_HOME", join(dir, "home"));
  await repo.write("a.ts", "const a = 1\nconst b = 2\nconst c = 3\n");
  await repo.commit("first");
  await repo.write("a.ts", "const a = 1\nconst b = 9\nconst c = 3\n");
  await addProject(repo.dir);
  wt = `/api/wt/${(await currentWorktree(repo.dir)).worktree.id}`;
  await mkdir(join(dir, "ui"));
  server = await startServer(join(dir, "ui"));
});
afterEach(async () => {
  await server.close();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

const state = async () => (await server.call("GET", wt)).body;
const asked = async () => JSON.parse(await readFile(join(dir, "asked.json"), "utf8"));
const start = (body: object = { agent: "claude", focus: "" }) => server.call("POST", `${wt}/ai`, body);
async function finished() {
  await expect.poll(async () => (await state()).ai.status, { timeout: 8_000 }).not.toBe("running");
  return state();
}
const comment = (fields: object) => ({ path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "why 9?", ...fields });

test("the comments of the AI are added as unread, with the name of who wrote them", async () => {
  await fakeAgent(dir, "claude", answer({ summary: "Looks fine", comments: [comment({}), comment({ side: "old", body: "was 2" })] }));
  expect((await server.call("GET", "/api/agents")).body).toEqual([{ id: "claude", name: "Claude Code" }]);
  const before = (await server.call("GET", `${wt}/version`)).body.version;
  expect((await start({ agent: "claude", focus: "look at the numbers" })).status).toBe(200);
  expect((await server.call("GET", `${wt}/version`)).body.version).not.toBe(before);
  const { ai, comments } = await finished();
  expect(ai).toMatchObject({ status: "done", name: "Claude Code", added: 2, skipped: 0, summary: "Looks fine" });
  expect(comments).toMatchObject([
    { startLine: 2, readCount: 0, anchor: { side: "new", code: ["const b = 9"] }, messages: [{ author: "llm", by: "Claude Code", body: "why 9?" }] },
    { anchor: { side: "old", code: ["const b = 2"] } },
  ]);
  const { prompt, args, cwd } = await asked();
  expect(cwd).toBe(repo.dir);
  expect(prompt).toContain("look at the numbers");
  expect(prompt).toMatch(/- +2 +\| const b = 2\n\+ +2 \| const b = 9/);
  expect(args).toContain("Read,Grep,Glob"); // it cannot edit or run anything
});

test("comments that do not point to real lines are left out", async () => {
  await fakeAgent(dir, "claude", answer({ comments: [comment({ startLine: 90, endLine: 91 }), comment({ path: "../x" }), comment({ body: " " }), "nope", comment({})] }));
  await start();
  const { ai, comments } = await finished();
  expect(ai).toMatchObject({ status: "done", added: 1, skipped: 4 });
  expect(comments).toHaveLength(1);
});

test("it is told what was already commented", async () => {
  await server.call("POST", `${wt}/comments`, { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "too big", expectedCode: ["const b = 9"] });
  await fakeAgent(dir, "claude", answer({ comments: [] }));
  await start();
  expect((await finished()).ai).toMatchObject({ status: "done", added: 0 });
  expect((await asked()).prompt).toContain("too big");
});

test("explains why it failed, and the notice can be closed", async () => {
  await fakeAgent(dir, "claude", `console.error("Please run /login"); process.exit(1);`);
  await start();
  expect((await finished()).ai).toMatchObject({ status: "failed", error: expect.stringContaining("Please run /login") });
  await fakeAgent(dir, "claude", `console.log("I could not do it");`);
  await start();
  expect((await finished()).ai).toMatchObject({ status: "failed", error: expect.stringContaining("I could not do it") });
  await server.call("DELETE", `${wt}/ai`);
  expect((await state()).ai).toBeNull();
});

test("only one at a time, and it can be stopped", async () => {
  await fakeAgent(dir, "claude", `setTimeout(() => {}, 60_000);`);
  await start();
  await expect.poll(() => asked().catch(() => null)).not.toBeNull();
  expect((await start()).status).toBe(409);
  const { pid } = await asked();
  await server.call("DELETE", `${wt}/ai`);
  expect((await state()).ai).toBeNull();
  await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }).toBe(false);
});

test("works when the app was started by Claude Code itself", async () => {
  vi.stubEnv("CLAUDECODE", "1");
  await fakeAgent(dir, "claude", answer({ comments: [] }));
  await start();
  await finished();
  expect((await asked()).nested).toBeUndefined();
});

test("rejects tools that are not installed and reviews without changes", async () => {
  await fakeAgent(dir, "codex", answer({ comments: [] }));
  expect((await start()).status).toBe(400);
  await repo.commit("second");
  await server.call("PUT", `${wt}/base`, { ref: "HEAD" });
  expect(await start({ agent: "codex", focus: "" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("no changes") } });
});
