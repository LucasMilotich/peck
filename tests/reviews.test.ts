import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { makeAnchor } from "../src/core/anchor";
import { resolveBase } from "../src/core/diff";
import { updateJson } from "../src/core/json-store";
import { locateComments, ReviewStore } from "../src/core/reviews";
import { currentWorktree } from "../src/core/worktrees";
import { makeRepo, type TestRepo } from "./helpers/repo";

let repo: TestRepo;
const code = ["one()", "two()", "three()"];
const anchor = () => makeAnchor("a.ts", "new", 2, 2, code);
const store = async (dir = repo.dir) => {
  const { repo: r, worktree } = await currentWorktree(dir);
  return new ReviewStore(r, worktree);
};
beforeEach(async () => {
  repo = await makeRepo();
  await repo.write("a.ts", code.join("\n") + "\n");
  await repo.commit("first");
});
afterEach(() => repo.cleanup());

test("everything survives a restart and stays out of git status", async () => {
  const s = await store();
  const c = await s.addComment(anchor(), "fix\nthis");
  await s.reply(c.id, "llm", "done");
  await s.setBase("main");
  await s.saveDraft({ key: `reply:${c.id}`, body: "half", anchor: null });
  const loaded = await (await store()).load();
  expect(loaded).toMatchObject({
    base: "main",
    drafts: [{ body: "half" }],
    comments: [{ id: c.id, status: "open", messages: [{ author: "user", body: "fix\nthis" }, { author: "llm", body: "done" }] }],
  });
  expect(c.id).toMatch(/^[0-9a-f]{8}$/);
  expect(await repo.git("status", "--porcelain")).toBe("");
});

test("comments belong to the branch and survive removing its worktree", async () => {
  const linked = join(repo.dir, "../linked");
  await repo.git("worktree", "add", "-q", "-b", "feat", linked);
  await (await store(linked)).addComment(anchor(), "on feat");
  expect((await (await store()).load()).comments).toEqual([]);
  await repo.git("worktree", "remove", linked);
  await repo.git("worktree", "add", "-q", linked, "feat");
  expect((await (await store(linked)).load()).comments).toHaveLength(1);
});

test("edits, resolves, reopens and deletes", async () => {
  const s = await store();
  const c = await s.addComment(anchor(), "typo");
  const edited = await s.editMessage(c.id, c.messages[0]!.id, "better");
  expect(edited.messages[0]).toMatchObject({ body: "better", editedAt: expect.any(String) });
  expect((await s.setStatus(c.id, "resolved")).status).toBe("resolved");
  expect((await s.setStatus(c.id, "open")).status).toBe("open");
  await s.deleteComment(c.id);
  expect((await s.load()).comments).toEqual([]);
});

test("an llm reply is unread until the user sees it or answers", async () => {
  const s = await store();
  const c = await s.addComment(anchor(), "x");
  expect(c.readCount).toBe(1);
  expect((await s.reply(c.id, "llm", "a")).readCount).toBe(1);
  await s.markRead(c.id);
  expect((await s.load()).comments[0]!.readCount).toBe(2);
  await s.reply(c.id, "llm", "b");
  expect((await s.reply(c.id, "user", "c")).readCount).toBe(4);
});

test("reply accepts a unique id prefix of at least four characters", async () => {
  const s = await store();
  const c = await s.addComment(anchor(), "x");
  expect((await s.reply(c.id.slice(0, 4), "llm", "ok")).messages).toHaveLength(2);
  await expect(s.reply(c.id.slice(0, 3), "llm", "ok")).rejects.toThrow(/4 characters/);
  await expect(s.reply("zzzzzzzz", "llm", "ok")).rejects.toThrow("zzzzzzzz");
  await updateJson(s.file, await s.load(), (r) => ({ ...r, comments: [{ ...c, id: "abcd1111" }, { ...c, id: "abcd2222" }] }));
  await expect(s.reply("abcd", "llm", "ok")).rejects.toThrow(/more than one/i);
});

test("rejects empty bodies and editing llm messages", async () => {
  const s = await store();
  await expect(s.addComment(anchor(), "  \n")).rejects.toThrow(/empty/);
  const c = await s.addComment(anchor(), "x");
  await expect(s.reply(c.id, "llm", "")).rejects.toThrow(/empty/);
  const replied = await s.reply(c.id, "llm", "mine");
  await expect(s.editMessage(c.id, replied.messages[1]!.id, "forged")).rejects.toThrow();
});

test("saving replaces a draft and an empty body removes it", async () => {
  const s = await store();
  await s.saveDraft({ key: "k", body: "a", anchor: anchor() });
  await s.saveDraft({ key: "k", body: "b", anchor: anchor() });
  expect((await s.load()).drafts.map((d) => d.body)).toEqual(["b"]);
  await s.saveDraft({ key: "k", body: "", anchor: null });
  expect((await s.load()).drafts).toEqual([]);
});

test("locates comments after edits, renames and deletions", async () => {
  const s = await store();
  await s.addComment(anchor(), "new side");
  await s.addComment(makeAnchor("a.ts", "old", 1, 1, code), "old side");
  const locate = async () => {
    const { worktree } = await currentWorktree(repo.dir);
    const comments = (await s.load()).comments;
    return (await locateComments(worktree, await resolveBase(worktree, null), comments)).map((c) => [c.path, c.startLine, c.outdated]);
  };
  await repo.write("a.ts", ["zero()", ...code].join("\n") + "\n");
  expect(await locate()).toEqual([["a.ts", 3, false], ["a.ts", 1, false]]);
  await repo.git("mv", "a.ts", "b.ts");
  expect(await locate()).toEqual([["b.ts", 3, false], ["b.ts", 1, false]]);
  await repo.git("rm", "-q", "-f", "b.ts");
  expect(await locate()).toEqual([["a.ts", null, true], ["a.ts", 1, false]]);
});

test("a comment on a renamed file survives the rename being undone", async () => {
  await repo.git("mv", "a.ts", "b.ts");
  const s = await store();
  await s.addComment(makeAnchor("b.ts", "old", 1, 1, code), "old side");
  const { worktree } = await currentWorktree(repo.dir);
  const base = await resolveBase(worktree, null);
  expect(await locateComments(worktree, base, (await s.load()).comments)).toMatchObject([{ path: "b.ts", startLine: 1 }]);
  await rm(join(repo.dir, "b.ts"));
  expect(await locateComments(worktree, base, (await s.load()).comments)).toMatchObject([{ path: "b.ts", outdated: true }]);
});

test("a file that cannot be read only makes its own comments outdated", async () => {
  await repo.write("lib/a.ts", code.join("\n"));
  await repo.commit("lib");
  const s = await store();
  await s.addComment(makeAnchor("lib/a.ts", "new", 2, 2, code), "inside");
  await s.addComment(anchor(), "fine");
  await rm(join(repo.dir, "lib"), { recursive: true });
  await symlink("/etc", join(repo.dir, "lib"));
  const { worktree } = await currentWorktree(repo.dir);
  const located = await locateComments(worktree, await resolveBase(worktree, null), (await s.load()).comments);
  expect(located.map((c) => c.outdated)).toEqual([true, false]);
});
