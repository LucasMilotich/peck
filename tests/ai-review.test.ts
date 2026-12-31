import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const reviewers = async () => (await server.call("GET", "/api/reviewers")).body.reviewers;
const idOf = async (tool: string) => (await reviewers()).find((r: any) => r.tool === tool)?.id;
const start = async (focus = "", ...tools: string[]) =>
  server.call("POST", `${wt}/ai`, { reviewers: await Promise.all((tools.length ? tools : ["claude"]).map(idOf)), focus });
const clear = async (tool = "claude") => server.call("DELETE", `${wt}/ai/${await idOf(tool)}`);
const INPUT = { model: "", url: "", selected: false, own: { agent: null, skills: [] }, project: {} };
/** The state once none is running. `ai` is the first one. */
async function finished() {
  await expect.poll(async () => (await state()).ai.map((a: any) => a.status), { timeout: 8_000 }).not.toContain("running");
  const end = await state();
  return { ...end, all: end.ai, ai: end.ai[0] };
}
const comment = (fields: object) => ({ path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "why 9?", ...fields });

test("the comments of the AI are added as unread, with the name of who wrote them", async () => {
  await fakeAgent(dir, "claude", answer({ summary: "Looks fine", comments: [comment({}), comment({ side: "old", body: "was 2" })] }));
  expect(await reviewers()).toMatchObject([{ name: "Claude Code", tool: "claude", problem: null }]);
  const before = (await server.call("GET", `${wt}/version`)).body.version;
  expect((await start("look at the numbers")).status).toBe(200);
  expect((await server.call("GET", `${wt}/version`)).body.version).not.toBe(before);
  const { ai, comments } = await finished();
  expect(ai).toMatchObject({ status: "done", name: "Claude Code", added: 2, skipped: 0, missing: [], summary: "Looks fine" });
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

test("the example of the answer names a file of the changes, which small models copy", async () => {
  await fakeAgent(dir, "claude", answer({ comments: [] }));
  await start();
  await finished();
  expect((await asked()).prompt).toContain('"comments": [{"path": "a.ts", "side": "new"');
});

test("tells step by step what a reviewer does, also when it has ended", async () => {
  await fakeAgent(dir, "claude", `console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Grep", input: { pattern: "b" } }] } })); console.log(JSON.stringify({ type: "result", result: '{"comments":[]}' }));`);
  await start();
  await finished();
  const steps = async () => (await server.call("GET", `${wt}/ai/${await idOf("claude")}`)).body;
  expect(await steps()).toMatchObject([{ text: "Sent 1 file to Claude Code" }, { text: "Searching for b" }]);
  expect(Date.parse((await steps())[0].at)).toBeGreaterThan(Date.now() - 60_000);
  await clear();
  expect(await steps()).toEqual([]);
});

test("the code of each comment comes with its colors", async () => {
  await fakeAgent(dir, "claude", answer({ comments: [comment({})] }));
  await start();
  const { comments, snippets } = await finished();
  const [line] = snippets[comments[0].id];
  expect(line.map((t: string[]) => t[0]).join("")).toBe("const b = 9");
  expect(line[0]).toEqual(["const", expect.stringMatching(/^#/), expect.stringMatching(/^#/)]);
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
  expect((await finished()).ai).toMatchObject({ status: "failed", needsLogin: true, error: expect.stringContaining("Please run /login") });
  await fakeAgent(dir, "claude", `console.log("I could not do it");`);
  await start();
  expect((await finished()).ai).toMatchObject({ status: "failed", error: expect.stringContaining("I could not do it") });
  await clear();
  expect((await state()).ai).toEqual([]);
});

test("the same reviewer only once at a time, and it can be stopped", async () => {
  await fakeAgent(dir, "claude", `setTimeout(() => {}, 60_000);`);
  await start();
  await expect.poll(() => asked().catch(() => null)).not.toBeNull();
  expect((await start()).status).toBe(409);
  const { pid } = await asked();
  await clear();
  expect((await state()).ai).toEqual([]);
  await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }).toBe(false);
});

test("works when the app was started by Claude Code itself", async () => {
  vi.stubEnv("CLAUDECODE", "1");
  await fakeAgent(dir, "claude", answer({ comments: [] }));
  await start();
  await finished();
  expect((await asked()).nested).toBeUndefined();
});

test("rejects unknown reviewers, tools that are not installed and reviews without changes", async () => {
  await fakeAgent(dir, "codex", answer({ comments: [] }));
  const gone = (await server.call("POST", "/api/reviewers", { ...INPUT, name: "Gone", tool: "claude" })).body.id;
  const codex = (await server.call("POST", "/api/reviewers", { ...INPUT, name: "Codex", tool: "codex" })).body.id;
  const ask = (reviewers: unknown) => server.call("POST", `${wt}/ai`, { reviewers, focus: "" });
  expect((await reviewers()).map((r: any) => r.problem)).toEqual(["Claude Code is not installed.", null]);
  expect(await ask([codex, gone])).toMatchObject({ status: 400, body: { error: "Claude Code is not installed." } });
  for (const bad of [[], [codex, "nope"], "all", undefined]) expect((await ask(bad)).status).toBe(400);
  expect((await state()).ai).toEqual([]);
  await repo.commit("second");
  await server.call("PUT", `${wt}/base`, { ref: "HEAD" });
  expect(await ask([codex])).toMatchObject({ status: 400, body: { error: expect.stringContaining("no changes") } });
});

const waits = (file: string, then: string) => `const wait = () => fs.existsSync(${JSON.stringify("DIR/")} + ${JSON.stringify(file)}) ? (() => { ${then} })() : setTimeout(wait, 20); wait();`;
const release = (file: string) => writeFile(join(dir, file), "");
const askedBy = (tool: string) => readFile(join(dir, `asked-${tool}.json`), "utf8").then(JSON.parse).catch(() => null);
async function two(claude: string, codex: string) {
  await fakeAgent(dir, "claude", claude.replaceAll("DIR/", `${dir}/`));
  await fakeAgent(dir, "codex", codex.replaceAll("DIR/", `${dir}/`));
}

test("several run at the same time, and each signs its own comments", async () => {
  await two(waits("go-a", answer({ comments: [comment({ body: "from a" })] })), waits("go-b", answer({ comments: [comment({ body: "from b" })] })));
  await server.call("POST", `${wt}/comments`, { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "already said", expectedCode: ["const b = 9"] });
  expect((await start("", "claude", "codex")).status).toBe(200);
  await expect.poll(async () => [await askedBy("claude"), await askedBy("codex")].includes(null), { timeout: 8_000 }).toBe(false); // both, before either ends
  const versions = [(await state()).version];
  await release("go-b");
  await expect.poll(async () => (await state()).ai.map((a: any) => a.status), { timeout: 8_000 }).toEqual(["running", "done"]);
  versions.push((await state()).version);
  await release("go-a");
  const { all, comments, version } = await finished();
  expect(new Set([...versions, version]).size).toBe(3);
  expect(all).toMatchObject([{ name: "Claude Code", added: 1 }, { name: "Codex", added: 1 }]);
  expect(comments.slice(1).map((c: any) => [c.messages[0].by, c.messages[0].body])).toEqual([["Codex", "from b"], ["Claude Code", "from a"]]);
  for (const tool of ["claude", "codex"]) expect((await askedBy(tool)).prompt).toContain("already said");
});

test("stopping one or its failure does not change the other", async () => {
  await two(`setTimeout(() => {}, 60_000);`, waits("go", answer({ comments: [comment({})] })));
  await start("", "claude", "codex");
  await clear("claude");
  expect((await state()).ai).toMatchObject([{ name: "Codex", status: "running" }]);
  await release("go");
  expect((await finished()).all).toMatchObject([{ name: "Codex", status: "done", added: 1 }]);
  await fakeAgent(dir, "claude", "process.exit(3)");
  await start();
  expect((await finished()).all).toMatchObject([{ name: "Codex", status: "done" }, { name: "Claude Code", status: "failed" }]);
});

test("with one running, another can start, but not a group that includes it", async () => {
  await two(`setTimeout(() => {}, 60_000);`, answer({ comments: [] }));
  await start();
  expect((await start("", "codex", "claude")).status).toBe(409);
  expect((await state()).ai).toHaveLength(1);
  expect((await start("", "codex")).status).toBe(200);
});

test("changing a reviewer does not touch its review; deleting it stops it", async () => {
  await fakeAgent(dir, "claude", waits("go", answer({ comments: [comment({})] })).replaceAll("DIR/", `${dir}/`));
  await start();
  const id = await idOf("claude");
  await server.call("PUT", `/api/reviewers/${id}`, { name: "Renamed" });
  await release("go");
  expect((await finished()).comments[0].messages[0].by).toBe("Claude Code");
  await fakeAgent(dir, "claude", `setTimeout(() => {}, 60_000);`);
  const before = (await asked()).pid;
  await start();
  await expect.poll(async () => (await asked().catch(() => ({ pid: before }))).pid, { timeout: 8_000 }).not.toBe(before);
  const { pid } = await asked();
  expect((await server.call("DELETE", `/api/reviewers/${id}`)).status).toBe(200);
  expect((await state()).ai).toEqual([]);
  await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }).toBe(false);
});

test("says which skills were missing, and lists what each tool has", async () => {
  await fakeAgent(dir, "claude", answer({ comments: [] }));
  await repo.write(".claude/skills/rules/SKILL.md", "---\nname: rules\ndescription: d\n---\nx\n");
  expect((await server.call("GET", `${wt}/extras?tool=claude`)).body.skills).toMatchObject([{ name: "rules", origin: "project" }]);
  expect((await server.call("GET", `${wt}/extras?tool=nope`)).status).toBe(400);
  const { id } = (await server.call("GET", "/api/projects")).body[0];
  await server.call("PUT", `/api/reviewers/${await idOf("claude")}`, { own: { agent: null, skills: ["gone"] }, project: { [id]: { agent: null, skills: ["rules"] } } });
  await start();
  expect((await finished()).ai).toMatchObject({ status: "done", missing: ["gone"] });
  expect((await asked()).prompt).toContain("peck:rules");
});
