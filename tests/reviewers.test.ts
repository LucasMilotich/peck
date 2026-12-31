import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getPrefs, setPrefs } from "../src/core/config";
import { addReviewer, listReviewers, removeReviewer, updateReviewer, type ReviewerInput } from "../src/core/reviewers";
import { NotFoundError } from "../src/core/reviews";
import { tempDir } from "./helpers/repo";

let dir: string;
beforeEach(async () => {
  dir = await tempDir();
  vi.stubEnv("LOCAL_REVIEW_HOME", join(dir, "home"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const CLAUDE = { id: "claude", name: "Claude Code" } as const;
const CODEX = { id: "codex", name: "Codex" } as const;
const input = (change: Partial<ReviewerInput> = {}): ReviewerInput => ({
  name: "GLM", tool: "opencode", model: "z/glm", url: "", selected: true, own: { agent: null, skills: [] }, project: {}, ...change,
});

test("starts with the tools that are installed, and only the first one selected", async () => {
  const first = await listReviewers([CLAUDE, CODEX]);
  expect(first).toMatchObject([
    { name: "Claude Code", tool: "claude", model: "", selected: true, own: { agent: null, skills: [] }, project: {} },
    { name: "Codex", tool: "codex", model: "", selected: false },
  ]);
  expect(await listReviewers([])).toEqual(first); // it was saved
});

test("with nothing installed it saves nothing, so tools installed later still show up", async () => {
  expect(await listReviewers([])).toEqual([]);
  expect(await listReviewers([CODEX])).toMatchObject([{ tool: "codex", selected: true }]);
});

test("an emptied list stays empty", async () => {
  const [only] = await listReviewers([CLAUDE]);
  await removeReviewer(only!.id);
  expect(await listReviewers([CLAUDE])).toEqual([]);
});

test("adding the first one by hand does not lose the installed tools' place", async () => {
  await listReviewers([CLAUDE]);
  const added = await addReviewer(input({ name: "  GLM  " }));
  expect(added.name).toBe("GLM");
  expect((await listReviewers([CLAUDE])).map((r) => r.name)).toEqual(["Claude Code", "GLM"]);
});

test.each([
  ["an empty name", { name: "  " }],
  ["a repeated name", { name: "glm" }],
  ["an unknown tool", { name: "x", tool: "cursor" as never }],
  ["a local server with no model", { name: "x", tool: "local", url: "http://localhost:11434", model: " " }],
  ["a local server with no address", { name: "x", tool: "local", url: "", model: "qwen" }],
  ["an address that is not a website", { name: "x", tool: "local", url: "file:///etc/passwd", model: "qwen" }],
  ["an address with a password", { name: "x", tool: "local", url: "http://me:secret@localhost", model: "qwen" }],
  ["a model that looks like an option", { name: "x", model: "--yolo" }],
  ["skills that are not a list", { name: "x", own: { agent: null, skills: "all" } as never }],
] as [string, Partial<ReviewerInput>][])("rejects %s", async (_, change) => {
  await addReviewer(input());
  await expect(addReviewer(input(change))).rejects.toThrow(/./);
  expect(await listReviewers([])).toHaveLength(1);
});

test("changing what is chosen in one project keeps the others", async () => {
  const { id } = await addReviewer(input({ project: { p2: { agent: "strict", skills: ["b"] } } }));
  const changed = await updateReviewer(id, { name: "GLM", model: "z/other", project: { p1: { agent: null, skills: ["a"] } } });
  expect(changed).toMatchObject({ id, model: "z/other", project: { p1: { skills: ["a"] }, p2: { agent: "strict", skills: ["b"] } } });
  expect(await listReviewers([])).toEqual([changed]);
});

test("a reviewer that is gone cannot be changed", async () => {
  await expect(updateReviewer("nope", { selected: false })).rejects.toThrow(NotFoundError);
});

test("the rest of the settings is kept", async () => {
  await setPrefs({ view: "split" });
  await addReviewer(input());
  expect(await getPrefs()).toMatchObject({ view: "split" });
});

test("with another tool, what was chosen for the old one is dropped in every project", async () => {
  const { id } = await addReviewer(input({ own: { agent: "a", skills: ["s"] }, project: { p2: { agent: "b", skills: [] } } }));
  expect(await updateReviewer(id, { tool: "claude", model: "opus" })).toMatchObject({ tool: "claude", model: "opus", own: { agent: null, skills: [] }, project: {} });
});
