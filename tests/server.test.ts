import { execFile } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { main } from "../src/cli";
import { addProject } from "../src/core/config";
import { ReviewStore } from "../src/core/reviews";
import { currentWorktree } from "../src/core/worktrees";
import { makeRepo, type TestRepo } from "./helpers/repo";
import { startServer, TOKEN, type TestServer } from "./helpers/server";

let repo: TestRepo;
let server: TestServer;
let wt: string;

beforeEach(async () => {
  repo = await makeRepo();
  vi.stubEnv("LOCAL_REVIEW_HOME", join(repo.dir, "../home"));
  const ui = join(repo.dir, "../ui");
  await mkdir(ui);
  await writeFile(join(ui, "index.html"), "<h1>ui</h1>");
  await writeFile(join(repo.dir, "../secret.txt"), "secret");
  await repo.write("a.ts", "const a = 1\nconst b = 2\n");
  await repo.commit("first");
  await repo.write("a.ts", "const a = 1\nconst b = 3\n");
  await addProject(repo.dir);
  wt = `/api/wt/${(await currentWorktree(repo.dir)).worktree.id}`;
  server = await startServer(ui);
});
afterEach(async () => {
  await server.close();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

function raw(path: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.port, path, headers }, async (res) => {
      let text = "";
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode!, text });
    }).on("error", reject).end();
  });
}

test("rejects requests without the token or from other sites", async () => {
  const token = { "x-review-token": TOKEN };
  expect((await raw("/api/health", {})).status).toBe(401);
  expect((await raw("/api/health", { "x-review-token": "nope" })).status).toBe(401);
  expect((await raw("/api/health", { ...token, host: "evil.com" })).status).toBe(403);
  expect((await raw("/", { host: "evil.com" })).status).toBe(403);
  expect((await raw("/api/health", { ...token, origin: "http://evil.com" })).status).toBe(403);
  expect(await raw("/api/health", { ...token, origin: server.url })).toEqual({ status: 200, text: JSON.stringify({ version: "test", pid: process.pid }) });
});

test("serves only the ui folder", async () => {
  expect(await raw("/", {})).toEqual({ status: 200, text: "<h1>ui</h1>" });
  for (const path of ["/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/nope.js", "/%zz"]) {
    const { status, text } = await raw(path, {});
    expect([path, status]).toEqual([path, 404]);
    expect(text).not.toContain("secret");
  }
});

test("unknown worktrees, files and routes are not found", async () => {
  expect((await server.call("GET", "/api/wt/ffffffffffffffff")).status).toBe(404);
  expect((await server.call("GET", `${wt}/file?path=../secret.txt`)).status).toBe(404);
  expect((await server.call("GET", "/api/nope")).status).toBe(404);
  expect((await server.call("POST", "/api/projects", { path: 3 })).status).toBe(400);
});

test("lists projects with counts, isolating broken worktrees", async () => {
  await repo.git("worktree", "add", "-q", "-b", "gone", "../gone");
  await rm(join(repo.dir, "../gone"), { recursive: true });
  const { body } = await server.call("GET", "/api/projects");
  expect(body).toMatchObject([
    {
      name: "repo",
      available: true,
      worktrees: [
        { branch: "main", files: 1, openComments: 0, unread: 0, error: null },
        { branch: "gone", files: 0, error: expect.stringContaining("no longer exists") },
      ],
    },
  ]);
});

test("adds and removes projects", async () => {
  const other = await makeRepo();
  const added = await server.call("POST", "/api/projects", { path: other.dir });
  expect(added.status).toBe(200);
  expect((await server.call("GET", "/api/projects")).body).toHaveLength(2);
  await server.call("DELETE", `/api/projects/${added.body.id}`);
  expect((await server.call("GET", "/api/projects")).body).toHaveLength(1);
  expect(await server.call("POST", "/api/projects", { path: "/nope" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("does not exist") } });
  await other.cleanup();
});

test("opens a file with highlighted tokens on both sides", async () => {
  const { body } = await server.call("GET", `${wt}/file?path=a.ts`);
  expect(body.hunks).toEqual([{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 }]);
  expect(body.oldTokens[1].map((t: string[]) => t[0]).join("")).toBe("const b = 2");
  expect(body.newTokens[1].map((t: string[]) => t[0]).join("")).toBe("const b = 3");
});

test("runs a whole comment conversation", async () => {
  const comment = { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "why 3?", expectedCode: ["const b = 3"] };
  const { body: c } = await server.call("POST", `${wt}/comments`, comment);
  await main(["reply", c.id, "because"], { cwd: repo.dir, stdin: Readable.from([]), out() {}, err() {} });
  expect((await server.call("GET", "/api/projects")).body[0].worktrees[0]).toMatchObject({ openComments: 1, unread: 1 });
  await server.call("POST", `${wt}/comments/${c.id}/read`);
  await server.call("POST", `${wt}/comments/${c.id}/replies`, { body: "ok" });
  await server.call("PATCH", `${wt}/comments/${c.id}/messages/${c.messages[0].id}`, { body: "why three?" });
  await server.call("PATCH", `${wt}/comments/${c.id}`, { status: "resolved" });
  expect((await server.call("GET", wt)).body.comments).toMatchObject([
    {
      startLine: 2,
      outdated: false,
      status: "resolved",
      messages: [{ body: "why three?" }, { author: "llm", body: "because" }, { author: "user", body: "ok" }],
    },
  ]);
  expect((await server.call("GET", "/api/projects")).body[0].worktrees[0]).toMatchObject({ openComments: 0, unread: 0 });
  expect((await server.call("PATCH", `${wt}/comments/${c.id}`, { status: "x" })).status).toBe(400);
  await server.call("DELETE", `${wt}/comments/${c.id}`);
  expect((await server.call("GET", wt)).body.comments).toEqual([]);
});

test("refuses a comment when the code changed under it", async () => {
  const comment = { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "x", expectedCode: ["const b = 9"] };
  expect((await server.call("POST", `${wt}/comments`, comment)).status).toBe(409);
  expect((await server.call("POST", `${wt}/comments`, { ...comment, endLine: 99 })).status).toBe(409);
});

test("stores drafts, base and preferences", async () => {
  await server.call("PUT", `${wt}/drafts`, { key: "reply:x", body: "half", anchor: null });
  await repo.git("branch", "other");
  await server.call("PUT", `${wt}/base`, { ref: "other" });
  expect((await server.call("GET", wt)).body).toMatchObject({
    chosenBase: "other",
    base: { ref: "other", reason: "chosen" },
    baseError: null,
    branches: ["main", "other"],
    drafts: [{ body: "half" }],
  });
  expect((await server.call("PUT", `${wt}/base`, { ref: "nope" })).status).toBe(400);
  await server.call("PUT", "/api/prefs", { view: "split" });
  expect((await server.call("GET", "/api/prefs")).body).toMatchObject({ view: "split" });
  expect((await server.call("PUT", "/api/prefs", { sidebarWidth: -5 })).status).toBe(400);
  await server.call("PUT", "/api/prefs", { aiOpen: true, aiSide: "bottom", aiHeight: 300 });
  expect((await server.call("GET", "/api/prefs")).body).toMatchObject({ aiOpen: true, aiSide: "bottom", aiWidth: 340, aiHeight: 300 });
  for (const bad of [{ aiSide: "left" }, { aiWidth: 5 }, { aiOpen: "yes" }]) expect((await server.call("PUT", "/api/prefs", bad)).status).toBe(400);
});

test("falls back to the automatic base when the chosen one disappears", async () => {
  await repo.git("branch", "other");
  await server.call("PUT", `${wt}/base`, { ref: "other" });
  await repo.git("branch", "-D", "other");
  expect((await server.call("GET", wt)).body).toMatchObject({ base: { ref: "main" }, baseError: expect.stringContaining("other") });
  let out = "";
  expect(await main(["comments"], { cwd: repo.dir, stdin: Readable.from([]), out: (s) => (out += s), err() {} })).toBe(0);
});

test("the version changes exactly when something changed", async () => {
  const version = async () => (await server.call("GET", `${wt}/version`)).body.version as string;
  let last = await version();
  expect(await version()).toBe(last);
  expect((await server.call("GET", wt)).body.version).toBe(last);
  const changes: [string, () => Promise<unknown>][] = [
    ["edit an already modified file", () => repo.write("a.ts", "const a = 1\nconst b = 44\n")],
    ["new file", () => repo.write("dir/con espacio.ts", "x\n")],
    ["edit an untracked file", () => repo.write("dir/con espacio.ts", "xy\n")],
    ["comment", () => server.call("PUT", `${wt}/drafts`, { key: "k", body: "b", anchor: null })],
    ["commit", () => repo.commit("second")],
    ["switch branch", () => repo.git("switch", "-q", "-c", "feat")],
  ];
  for (const [name, change] of changes) {
    await change();
    const next = await version();
    expect(next, name).not.toBe(last);
    last = next;
  }
});

test("a comment does not change the version of the files", async () => {
  const before = (await server.call("GET", wt)).body;
  await server.call("PUT", `${wt}/drafts`, { key: "k", body: "b", anchor: null });
  const after = (await server.call("GET", wt)).body;
  expect(after.version).not.toBe(before.version);
  expect(before.filesVersion).toMatch(/^[0-9a-f]{16}$/);
  expect(after.filesVersion).toBe(before.filesVersion);
});

test("rejects oversized and malformed bodies", async () => {
  expect((await server.call("PUT", `${wt}/drafts`, { key: "k", body: "x".repeat(1_100_000), anchor: null })).status).toBe(413);
  const res = await fetch(`${server.url}${wt}/drafts`, { method: "PUT", headers: { "x-review-token": TOKEN }, body: "{oops" });
  expect(res.status).toBe(400);
});

test("writes from a page that still shows another branch never land on the current one", async () => {
  const key = (await server.call("GET", wt)).body.reviewKey as string;
  expect(key).toBe("branch:main");
  const headers = { "x-review-key": encodeURIComponent(key) };
  await repo.git("switch", "-q", "-c", "feat");
  await server.call("PUT", `${wt}/drafts`, { key: "new:1", body: "de main", anchor: null }, headers);
  const comment = { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "x", expectedCode: ["const b = 3"] };
  expect((await server.call("POST", `${wt}/comments`, comment, headers)).status).toBe(409);
  expect((await server.call("GET", wt)).body).toMatchObject({ reviewKey: "branch:feat", drafts: [], comments: [] });
  await repo.git("switch", "-q", "main");
  expect((await server.call("GET", wt)).body.drafts).toMatchObject([{ body: "de main" }]);
  expect((await server.call("PUT", `${wt}/drafts`, { key: "k", body: "x", anchor: null }, { "x-review-key": "../../x" })).status).toBe(400);
});

const projectId = async () => (await server.call("GET", "/api/projects")).body[0].id as string;

test("reviews a branch that has no worktree, from its commits only", async () => {
  await repo.git("stash", "-q");
  await repo.git("switch", "-q", "-c", "feat");
  await repo.write("a.ts", "const a = 1\nconst b = 99\n");
  await repo.write("link", "x");
  await repo.commit("on feat");
  await repo.git("switch", "-q", "main");
  await repo.write("a.ts", "sin commitear en main\n");
  const project = await projectId();
  const { body } = await server.call("GET", `/api/projects/${project}/branches`);
  expect(body).toMatchObject({ main: "main", branches: [{ name: "feat", checkedOut: false }, { name: "main", checkedOut: true }] });
  const { body: opened } = await server.call("POST", `/api/projects/${project}/branches`, { name: "feat" });
  const at = `/api/wt/${opened.id}`;
  const state = (await server.call("GET", at)).body;
  expect(state).toMatchObject({ reviewKey: "branch:feat", worktree: { kind: "branch" }, base: { ref: "main" } });
  expect(state.files.map((f: any) => [f.path, f.status])).toEqual([["a.ts", "modified"], ["link", "added"]]);
  expect((await server.call("GET", `${at}/file?path=a.ts`)).body).toMatchObject({ newText: "const a = 1\nconst b = 99\n", hunks: [{ oldStart: 2 }] });
  const comment = { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "99?", expectedCode: ["const b = 99"] };
  expect((await server.call("POST", `${at}/comments`, comment)).status).toBe(200);
  expect((await server.call("GET", at)).body.comments).toMatchObject([{ startLine: 2, outdated: false }]);
  expect((await server.call("GET", "/api/projects")).body[0].worktrees).toMatchObject([{ branch: "main" }, { branch: "feat", kind: "branch", files: 2, openComments: 1 }]);

  // Once checked out, the same review continues on the worktree, and the branch is not listed twice.
  await repo.git("worktree", "add", "-q", "../feat", "feat");
  expect((await server.call("GET", at)).body).toMatchObject({ worktree: { kind: "worktree" }, comments: [{ outdated: false }] });
  expect((await server.call("GET", "/api/projects")).body[0].worktrees).toHaveLength(2);
  await repo.git("worktree", "remove", "../feat");
  await server.call("DELETE", `/api/projects/${project}/branches?name=feat`);
  expect((await server.call("GET", "/api/projects")).body[0].worktrees).toHaveLength(1);
});

test("a pinned branch that was deleted is shown as gone, and an unknown one is refused", async () => {
  await repo.git("branch", "feat");
  const project = await projectId();
  await server.call("POST", `/api/projects/${project}/branches`, { name: "feat" });
  await repo.git("branch", "-D", "feat");
  expect((await server.call("GET", "/api/projects")).body[0].worktrees[1]).toMatchObject({ branch: "feat", error: expect.stringContaining("no longer exists") });
  expect((await server.call("POST", `/api/projects/${project}/branches`, { name: "nope" })).status).toBe(400);
});

test("creates worktrees for existing, new and remote branches", async () => {
  await repo.git("branch", "feat/x");
  await repo.git("clone", "-q", "--bare", ".", "../origin.git");
  await repo.git("remote", "add", "origin", "../origin.git");
  await repo.git("branch", "-D", "feat/x");
  await repo.git("fetch", "-q");
  await repo.git("branch", "old");
  const project = await projectId();
  const url = `/api/projects/${project}/worktrees`;
  const parent = join(repo.dir, "..");
  expect((await server.call("GET", `/api/projects/${project}/branches`)).body).toMatchObject({ folder: parent, prefix: "repo-" });
  const make = async (branch: string, from: string | null, name: string) => {
    const { status, body } = await server.call("POST", url, { branch, from, path: join(parent, name) });
    expect([status, body.error]).toEqual([200, undefined]);
    return (await server.call("GET", `/api/wt/${body.id}`)).body.worktree;
  };
  expect(await make("old", null, "w-old")).toMatchObject({ branch: "old", path: join(parent, "w-old") });
  expect(await make("nueva", "origin/main", "w-nueva")).toMatchObject({ branch: "nueva" });
  await expect(repo.git("rev-parse", "nueva@{upstream}")).rejects.toThrow();
  expect(await make("origin/feat/x", null, "w-x")).toMatchObject({ branch: "feat/x" });
  expect((await repo.git("rev-parse", "--abbrev-ref", "feat/x@{upstream}")).trim()).toBe("origin/feat/x");
  for (const body of [
    { branch: "old", from: null, path: join(parent, "otra") }, // already checked out
    { branch: "con espacio", from: "main", path: join(parent, "otra") },
    { branch: "-x", from: "main", path: join(parent, "otra") },
    { branch: "otra", from: "main", path: "relativa" },
    { branch: "otra", from: "main", path: join(parent, "w-old") }, // folder in use
  ])
    expect(await server.call("POST", url, body)).toMatchObject({ status: 400, body: { error: expect.stringMatching(/\S/) } });
});

test("a file marked as read stays so until its content changes", async () => {
  const seen = async () => {
    const { viewed, changedSinceViewed } = (await server.call("GET", wt)).body;
    return { viewed, changedSinceViewed };
  };
  const { fingerprint } = (await server.call("GET", `${wt}/file?path=a.ts`)).body;
  await server.call("PUT", `${wt}/viewed`, { path: "a.ts", viewed: true, fingerprint });
  expect(await seen()).toEqual({ viewed: ["a.ts"], changedSinceViewed: [] });
  await repo.write("a.ts", "const a = 1\nconst b = 3\n"); // same content
  await repo.write("b.ts", "otro\n");
  expect(await seen()).toEqual({ viewed: ["a.ts"], changedSinceViewed: [] });
  await repo.commit("commit the same content");
  await server.call("PUT", `${wt}/base`, { ref: "HEAD~1" });
  expect((await seen()).viewed).toEqual(["a.ts"]);
  await repo.write("a.ts", "const a = 1\nconst b = 4\n");
  expect(await seen()).toEqual({ viewed: [], changedSinceViewed: ["a.ts"] });
  // What counts is what was on screen, not what is on disk by the time of the click.
  await server.call("PUT", `${wt}/viewed`, { path: "a.ts", viewed: true, fingerprint });
  expect((await seen()).viewed).toEqual([]);
  await server.call("PUT", `${wt}/viewed`, { path: "a.ts", viewed: true, fingerprint: null });
  expect((await seen()).viewed).toEqual(["a.ts"]);
  await server.call("PUT", `${wt}/viewed`, { path: "a.ts", viewed: false });
  expect(await seen()).toEqual({ viewed: [], changedSinceViewed: [] });
});

test("a branch without a worktree has no folder to open a terminal in", async () => {
  await repo.git("branch", "feat");
  const { body } = await server.call("POST", `/api/projects/${await projectId()}/branches`, { name: "feat" });
  expect(await server.call("POST", `/api/wt/${body.id}/terminal`)).toMatchObject({ status: 400, body: { error: expect.stringContaining("no worktree") } });
  expect((await server.call("PUT", "/api/prefs", { filesCollapsed: "yes" })).status).toBe(400);
});

test("a reply saved while the state is being read is not missed", async () => {
  const comment = { path: "a.ts", side: "new", startLine: 2, endLine: 2, body: "?", expectedCode: ["const b = 3"] };
  await repo.write("a.ts", "const a = 1\nconst b = 3\n");
  const { id } = (await server.call("POST", `${wt}/comments`, comment)).body;
  const { repo: r, worktree } = await currentWorktree(repo.dir);
  const store = new ReviewStore(r, worktree);
  // A git that takes its time to say what changed: the reply arrives meanwhile.
  const bin = join(repo.dir, "../bin");
  await mkdir(bin);
  const real = (await promisify(execFile)("which", ["git"])).stdout.trim();
  await writeFile(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" status "*) touch "${bin}/asked"; sleep 0.4;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  const reading = server.call("GET", wt);
  await vi.waitFor(() => access(join(bin, "asked")), { interval: 10 });
  await store.reply(id, "llm", "done");
  const seen = (await reading).body;
  const { version } = (await server.call("GET", `${wt}/version`)).body;
  // Either it is already there, or the page will notice that something changed.
  expect(seen.comments[0].messages.length === 2 || version !== seen.version).toBe(true);
});
