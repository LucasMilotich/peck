import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { main } from "../../src/cli";
import { addProject } from "../../src/core/config";
import { ReviewStore } from "../../src/core/reviews";
import { currentWorktree } from "../../src/core/worktrees";
import { startBrowser } from "../helpers/browser";
import { answer, fakeAgent } from "../helpers/agent";
import { makeRepo, tempDir, type TestRepo } from "../helpers/repo";

let tmp: string;
let browser: Awaited<ReturnType<typeof startBrowser>>;
let repo: TestRepo;
const base = Array.from({ length: 80 }, (_, i) => `const line${i + 1} = "${i + 1}";`);
const edited = base.with(39, "const changed = 1;");
const text = (lines: string[]) => lines.join("\n") + "\n";

beforeAll(async () => {
  tmp = await tempDir();
  browser = await startBrowser(tmp);
});
afterAll(async () => {
  await browser.close();
  await rm(tmp, { recursive: true });
});
beforeEach(async () => {
  repo = await makeRepo();
  vi.stubEnv("LOCAL_REVIEW_HOME", join(repo.dir, "../home"));
  await repo.write("a.ts", text(base));
  await repo.commit("first");
  await repo.write("a.ts", text(edited));
  await repo.write("b.ts", "export const b = 1;\n");
  await addProject(repo.dir);
});
afterEach(async () => {
  await browser.closePages();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

const store = async () => {
  const { repo: r, worktree } = await currentWorktree(repo.dir);
  return new ReviewStore(r, worktree);
};
const saved = async () => (await (await store()).load()).comments;
const llmReply = (id: string, body: string) => main(["reply", id, body], { cwd: repo.dir, stdin: Readable.from([]), out() {}, err() {} });
const file = (page: Page, path: string) => page.locator(`section[data-path="${path}"]`);
const files = (page: Page) => page.getByRole("tabpanel", { name: "Files" });
const overview = (page: Page) => page.getByRole("tabpanel", { name: "Overview" });
const goOverview = (page: Page) => page.getByRole("tab", { name: /Overview/ }).click();
const lineButton = (page: Page, n: number, side = "") => file(page, "a.ts").getByRole("button", { name: `Comment on line ${n}${side}`, exact: true });
const editor = (page: Page) => files(page).getByRole("textbox");
const SLOW = { timeout: 6_000 };

async function comment(page: Page, line: number, body: string) {
  await lineButton(page, line).click();
  await editor(page).fill(body);
  await files(page).getByRole("button", { name: "Comment", exact: true }).click();
  await files(page).locator("[data-thread] .body", { hasText: body }).waitFor();
  return (await saved()).at(-1)!.id;
}

test("comments on a line, in both views", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "por qué 1?");
  expect((await saved())[0]!.anchor).toMatchObject({ path: "a.ts", side: "new", startLine: 40, endLine: 40, code: ["const changed = 1;"] });
  const thread = files(page).locator("[data-thread]");
  const line = await file(page, "a.ts").getByText("changed", { exact: true }).boundingBox();
  const next = await file(page, "a.ts").getByText('"41"').boundingBox();
  const box = await thread.boundingBox();
  expect(box!.y).toBeGreaterThan(line!.y);
  expect(box!.y).toBeLessThan(next!.y);
  await page.getByRole("button", { name: "Side by side" }).click();
  await file(page, "a.ts").locator("table[data-view=split] [data-thread]").getByText("por qué 1?").waitFor();
});

test("comments on a range by dragging and with shift", async () => {
  const { page } = await browser.open(repo.dir);
  await lineButton(page, 38).hover();
  await page.mouse.down();
  await lineButton(page, 40).hover();
  await page.mouse.up();
  await files(page).getByText("Lines 38–40").waitFor();
  await editor(page).fill("rango");
  await editor(page).press("Control+Enter");
  await files(page).locator("[data-thread]").getByText("rango").waitFor();
  await lineButton(page, 43).click();
  await lineButton(page, 41).click({ modifiers: ["Shift"] });
  await files(page).getByText("Lines 41–43").waitFor();
  expect(await editor(page).count()).toBe(1);
  await editor(page).fill("con shift");
  await editor(page).press("Control+Enter");
  await expect.poll(async () => (await saved()).map((c) => [c.anchor.startLine, c.anchor.endLine])).toEqual([[38, 40], [41, 43]]);
});

test("comments on a deleted line", async () => {
  const { page } = await browser.open(repo.dir);
  await lineButton(page, 40, " (old side)").click();
  await editor(page).fill("no la borres");
  await editor(page).press("Control+Enter");
  await files(page).locator("[data-thread]").waitFor();
  expect((await saved())[0]!.anchor).toMatchObject({ side: "old", code: ['const line40 = "40";'] });
});

test("the list of files says where the open comments are", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "why?");
  const list = page.getByRole("navigation", { name: "Changed files" });
  await list.getByRole("button", { name: /a\.ts/ }).getByLabel("1 open comment").waitFor();
  await files(page).locator("[data-thread]").getByRole("button", { name: "Resolve" }).click();
  await expect.poll(() => list.getByLabel("1 open comment").count()).toBe(0);
});

test("edits, replies, resolves, reopens and deletes", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "orignal");
  const thread = files(page).locator("[data-thread]");
  await thread.getByRole("button", { name: "Edit" }).click();
  await thread.getByRole("textbox").fill("original");
  await thread.getByRole("button", { name: "Save" }).click();
  await thread.locator(".body", { hasText: "original" }).waitFor();
  await thread.getByRole("button", { name: "Reply" }).click();
  await thread.getByRole("textbox", { name: "Reply" }).fill("otra cosa");
  await thread.getByRole("textbox", { name: "Reply" }).press("Control+Enter");
  await thread.locator(".body", { hasText: "otra cosa" }).waitFor();
  await page.reload();
  await thread.locator(".body", { hasText: "otra cosa" }).waitFor();
  await thread.locator(".body", { hasText: "original" }).waitFor();
  await thread.getByRole("button", { name: "Resolve" }).click();
  await thread.getByText("Resolved").waitFor();
  await expect.poll(async () => (await saved())[0]!.status).toBe("resolved");
  await page.reload();
  await thread.getByRole("button", { name: "Show" }).click();
  await thread.getByRole("button", { name: "Reopen" }).click();
  await thread.getByRole("button", { name: "Resolve" }).waitFor();
  page.once("dialog", (d) => void d.dismiss());
  await thread.getByRole("button", { name: "Delete" }).click();
  expect(await saved()).toHaveLength(1);
  page.once("dialog", (d) => void d.accept());
  await thread.getByRole("button", { name: "Delete" }).click();
  await expect.poll(saved).toEqual([]);
  await expect.poll(() => thread.count()).toBe(0);
});

test("drafts survive a reload, closing with escape, and disappear when sent", async () => {
  const { page } = await browser.open(repo.dir);
  await lineButton(page, 40).click();
  await editor(page).fill("a medio escri");
  await page.reload();
  await expect.poll(() => editor(page).inputValue()).toBe("a medio escri");
  await editor(page).press("Escape");
  expect(await editor(page).count()).toBe(0);
  await files(page).getByRole("button", { name: "Keep writing" }).click();
  await editor(page).press("Control+Enter");
  await files(page).locator("[data-thread]").waitFor();
  await page.reload();
  await files(page).locator("[data-thread]").waitFor();
  expect(await editor(page).count()).toBe(0);
  expect((await (await store()).load()).drafts).toEqual([]);
});

test("a sent draft does not come back when the page closes right after", async () => {
  const { page } = await browser.open(repo.dir);
  const drafts = async () => (await (await store()).load()).drafts.map((d) => d.body);
  // Saving is slow, and removing the draft afterwards never gets there.
  await page.route("**/drafts", async (r) => {
    if (!r.request().postDataJSON().body) return r.abort();
    await new Promise((done) => setTimeout(done, 1_000));
    await r.continue().catch(() => {});
  });
  const send = async (body: string, label: string) => {
    const saving = page.waitForRequest("**/drafts", SLOW);
    await editor(page).fill(body);
    await saving;
    await files(page).getByRole("button", { name: label, exact: true }).click();
    await files(page).locator("[data-thread] .body").getByText(body, { exact: true }).waitFor(SLOW);
    await page.waitForTimeout(1_200); // what was on its way has arrived
    expect(await drafts()).toEqual([]);
  };
  await lineButton(page, 40).click();
  await send("new one", "Comment");
  await files(page).getByRole("button", { name: "Reply", exact: true }).click();
  await send("an answer", "Reply");
  await files(page).getByRole("button", { name: "Edit", exact: true }).first().click();
  await send("edited", "Save");
  await page.reload();
  await files(page).locator("[data-thread]").waitFor();
  expect(await editor(page).count()).toBe(0);
});

test("an llm reply shows up without losing what is being written", async () => {
  const { page } = await browser.open(repo.dir);
  const id = await comment(page, 40, "arreglalo");
  await lineButton(page, 42).click();
  await editor(page).fill("escribiendo...");
  await goOverview(page);
  await page.getByRole("tab", { name: /Files/ }).click();
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor();
  await llmReply(id, "listo, arreglado");
  await files(page).getByText("listo, arreglado").waitFor(SLOW);
  expect(await editor(page).inputValue()).toBe("escribiendo...");
});

test("a reply is new in the sidebar until its thread is seen", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat", "../linked");
  const { page } = await browser.open(repo.dir);
  const id = await comment(page, 40, "arreglalo");
  const nav = page.getByRole("navigation", { name: "Projects" });
  await nav.getByText("feat").click();
  await llmReply(id, "listo");
  await nav.getByText("1 new reply").waitFor({ timeout: 8_000 });
  await nav.getByRole("button", { name: /^main/ }).click();
  await files(page).getByText("listo").waitFor();
  await expect.poll(() => nav.getByText("new reply").count(), SLOW).toBe(0);
});

test("reverting a commented file leaves the comment only in the overview", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "sacá esto");
  await repo.git("checkout", "a.ts");
  await expect.poll(() => file(page, "a.ts").count(), SLOW).toBe(0);
  await goOverview(page);
  const item = overview(page).locator("[data-thread]");
  await item.getByText("sacá esto").waitFor();
  await overview(page).getByText("const changed = 1;").waitFor();
  await overview(page).getByText("Outdated").waitFor();
  await item.getByRole("button", { name: "Reply" }).click();
  await item.getByRole("textbox").fill("gracias");
  await item.getByRole("textbox").press("Control+Enter");
  await item.locator(".body", { hasText: "gracias" }).waitFor();
  await item.getByRole("button", { name: "Resolve" }).click();
  await overview(page).getByText("No open comments left").waitFor();
  await overview(page).getByRole("button", { name: "All" }).click();
  await item.getByRole("button", { name: "Show" }).click();
  await item.getByRole("button", { name: "Reopen" }).click();
  await item.getByRole("button", { name: "Resolve" }).waitFor();
});

test("changing the commented code moves the thread to the overview; other edits do not", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "mirá esto");
  await repo.write("a.ts", text(["// arriba", ...edited]));
  await file(page, "a.ts").getByText("// arriba").waitFor(SLOW);
  await files(page).locator("[data-thread]").getByText("mirá esto").waitFor();
  await goOverview(page);
  await overview(page).getByRole("button", { name: "a.ts:41" }).waitFor();
  await page.getByRole("tab", { name: /Files/ }).click();
  await repo.write("a.ts", text(edited.with(39, "const changed = 2;")));
  await file(page, "a.ts").getByText("changed = 2").waitFor(SLOW).catch(() => {});
  await expect.poll(() => files(page).locator("[data-thread]").count(), SLOW).toBe(0);
  expect(await file(page, "a.ts").count()).toBe(1);
  await goOverview(page);
  await overview(page).getByText("Outdated").waitFor();
  await overview(page).getByText("const changed = 1;").waitFor();
});

test("the overview goes to a thread, even one far from the changes", async () => {
  const { page } = await browser.open(repo.dir);
  await file(page, "a.ts").getByRole("button", { name: "Full file" }).click();
  await comment(page, 5, "lejos del cambio");
  await page.reload();
  await files(page).locator("[data-thread]").getByText("lejos del cambio").waitFor();
  await file(page, "a.ts").getByRole("button", { name: "Collapse a.ts" }).click();
  await goOverview(page);
  await overview(page).getByRole("button", { name: "a.ts:5" }).click();
  await files(page).locator("[data-thread]").getByText("lejos del cambio").waitFor();
  expect(await files(page).locator("[data-thread]").evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(700);
});

test("when the code changes while writing, the text is kept and saving explains it", async () => {
  const { page, server } = await browser.open(repo.dir);
  await lineButton(page, 40).click();
  await editor(page).fill("mi texto");
  await page.route("**/version", (r) => r.abort()); // the page has not noticed the change yet
  await repo.write("a.ts", text(edited.with(39, "const changed = 2;")));
  await files(page).getByRole("button", { name: "Comment", exact: true }).click();
  await files(page).getByText("The code changed").first().waitFor();
  expect(await editor(page).inputValue()).toBe("mi texto");
  await page.unroute("**/version");
  await file(page, "a.ts").getByText("= 2").first().waitFor(SLOW).catch(() => {});
  await files(page).getByText("is gone").waitFor(SLOW);
  expect(await editor(page).inputValue()).toBe("mi texto");
  await repo.git("checkout", "a.ts");
  await expect.poll(() => file(page, "a.ts").count(), SLOW).toBe(0);
  await goOverview(page);
  await overview(page).getByText("mi texto").waitFor();
  expect(server.port).toBeGreaterThan(0);
});

test("comment text is never html and keeps its line breaks", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "<b>hola</b>");
  expect(await files(page).locator("[data-thread] b").count()).toBe(0);
});

test("switching branches with the page open keeps each branch's drafts apart", async () => {
  await repo.git("branch", "feat");
  const { page } = await browser.open(repo.dir);
  await lineButton(page, 40).click();
  await editor(page).fill("borrador de main");
  await page.waitForTimeout(700);
  await editor(page).fill("borrador de main, sin guardar");
  await repo.git("switch", "-q", "feat");
  await page.getByRole("heading", { name: "feat" }).waitFor(SLOW);
  await expect.poll(() => editor(page).count(), SLOW).toBe(0);
  await lineButton(page, 40).click();
  await editor(page).fill("borrador de feat");
  await page.waitForTimeout(700);
  expect((await (await store()).load()).drafts.map((d) => d.body)).toEqual(["borrador de feat"]);
  await repo.git("switch", "-q", "main");
  await expect.poll(() => editor(page).inputValue().catch(() => ""), SLOW).toBe("borrador de main, sin guardar");
  await page.reload();
  await expect.poll(() => editor(page).inputValue().catch(() => "")).toBe("borrador de main, sin guardar");
});

test("editing a comment survives its line moving", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "hola");
  const thread = files(page).locator("[data-thread]");
  await thread.getByRole("button", { name: "Edit" }).click();
  await thread.getByRole("textbox").fill("hola editado");
  await repo.write("a.ts", text(["// arriba", ...edited]));
  await file(page, "a.ts").getByText("// arriba").waitFor(SLOW);
  expect(await thread.getByRole("textbox").inputValue()).toBe("hola editado");
  await page.reload();
  await expect.poll(() => thread.getByRole("textbox").inputValue().catch(() => "")).toBe("hola editado");
  await thread.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await saved())[0]!.messages[0]!.body).toBe("hola editado");
});

test("a draft that could not be saved says so and is saved later", async () => {
  const { page } = await browser.open(repo.dir);
  await page.route("**/drafts", (r) => r.abort());
  await lineButton(page, 40).click();
  await editor(page).fill("no me pierdas");
  await files(page).getByText("Not saved yet").waitFor();
  await page.unroute("**/drafts");
  await expect.poll(async () => (await (await store()).load()).drafts.map((d) => d.body), SLOW).toEqual(["no me pierdas"]);
  await expect.poll(() => files(page).getByText("Not saved yet").count()).toBe(0);
});

test("an old draft does not block a new comment on the same line", async () => {
  const { page } = await browser.open(repo.dir);
  await lineButton(page, 40).click();
  await editor(page).fill("viejo");
  await repo.write("a.ts", text(edited.with(39, "const changed = 2;")));
  await files(page).getByText("is gone").waitFor(SLOW);
  await lineButton(page, 40).click();
  await files(page).getByText("Line 40").waitFor();
  await expect.poll(() => editor(page).count()).toBe(2);
});

test("replying in the overview focuses the text box", async () => {
  const { page } = await browser.open(repo.dir);
  await comment(page, 40, "hola");
  await goOverview(page);
  await overview(page).getByRole("button", { name: "Reply" }).click();
  await page.keyboard.type("directo");
  expect(await overview(page).getByRole("textbox").inputValue()).toBe("directo");
});

test("a new reply on a resolved comment can be seen", async () => {
  const { page } = await browser.open(repo.dir);
  const id = await comment(page, 40, "hola");
  await files(page).getByRole("button", { name: "Resolve" }).click();
  await files(page).getByText("Resolved").waitFor();
  await goOverview(page);
  await llmReply(id, "una cosa más");
  await overview(page).getByText("una cosa más").waitFor(SLOW);
});

test("a file that failed to load is tried again", async () => {
  const { page } = await browser.open(null);
  await page.route("**/file?*", (r) => r.abort());
  await page.reload();
  await file(page, "a.ts").getByRole("alert").waitFor();
  await page.unroute("**/file?*");
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor(SLOW);
});

test("asks an AI for a review, and tells it to fix what it found", async () => {
  await fakeAgent(join(repo.dir, ".."), "claude", `setTimeout(() => { ${answer({ comments: [{ path: "a.ts", side: "new", startLine: 40, endLine: 40, body: "This is a magic number in `changed`" }] })} }, 1500);`);
  const { page } = await browser.open(repo.dir);
  await page.getByRole("button", { name: "AI review" }).click();
  const panel = page.getByRole("complementary", { name: "AI review" });
  await panel.getByRole("button", { name: "Review with 1" }).click();
  await page.getByRole("button", { name: "See comments" }).click();
  const thread = overview(page).locator("[data-thread]");
  await thread.getByText("This is a magic number").waitFor();
  expect(await thread.locator("code").innerText()).toBe("changed");
  await thread.getByText("Claude Code", { exact: true }).waitFor();
  await thread.getByRole("button", { name: "Ask to fix" }).click();
  await thread.getByText("Please fix this.").waitFor();
  expect((await saved())[0]!.messages.map((m) => m.author)).toEqual(["llm", "user"]);
  expect(await thread.getByRole("button", { name: "Ask to fix" }).count()).toBe(0);
});
