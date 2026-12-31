import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { addProject } from "../../src/core/config";
import { answer, fakeAgent } from "../helpers/agent";
import { startBrowser } from "../helpers/browser";
import { makeRepo, tempDir, type TestRepo } from "../helpers/repo";

let tmp: string;
let dir: string;
let browser: Awaited<ReturnType<typeof startBrowser>>;
let repo: TestRepo;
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
  dir = join(repo.dir, "..");
  vi.stubEnv("LOCAL_REVIEW_HOME", join(dir, "home"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("CODEX_HOME", "");
  await repo.write("a.ts", "const a = 1;\n");
  await repo.commit("first");
  await repo.write("a.ts", "const a = 2;\n");
  await addProject(repo.dir);
});
afterEach(async () => {
  await browser.closePages();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

const SLOW = { timeout: 8_000 };
const toggle = (page: Page) => page.getByRole("button", { name: /^AI review/ });
const panel = (page: Page) => page.getByRole("complementary", { name: "AI review" });
const reviewer = (page: Page, name: string) => panel(page).getByRole("listitem").filter({ hasText: name });
const handle = (page: Page) => page.getByRole("separator", { name: "AI review size" });
const box = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
const finding = (body: string) => answer({ summary: "Fine", comments: [{ path: "a.ts", side: "new", startLine: 1, endLine: 1, body }] });
/** Answers once the test creates the file. */
const waits = (file: string, then: string) => `const wait = () => fs.existsSync(${JSON.stringify(join(dir, file))}) ? (() => { ${then} })() : setTimeout(wait, 20); wait();`;
async function saved(page: Page, action: () => Promise<unknown>, path: string) {
  await Promise.all([page.waitForResponse((r) => r.url().includes(path) && r.request().method() !== "GET"), action()]);
}

test("the panel opens, moves and changes its size, and is as it was after reloading", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  expect(await toggle(page).getAttribute("aria-expanded")).toBe("true");
  const right = await box(panel(page));
  expect(right.width).toBe(340);
  expect(right.x + right.width).toBe(1280);
  await handle(page).focus();
  await saved(page, () => page.keyboard.press("ArrowLeft"), "/prefs");
  expect((await box(panel(page))).width).toBe(350);
  await panel(page).getByRole("button", { name: "Move to bottom" }).click();
  const bottom = await box(panel(page));
  expect(bottom.height).toBe(280);
  expect(bottom.y + bottom.height).toBe(720);
  expect(bottom.width).toBeGreaterThan(900);
  await handle(page).focus();
  await saved(page, () => page.keyboard.press("ArrowUp"), "/prefs");
  await page.reload();
  await panel(page).waitFor(SLOW);
  expect((await box(panel(page))).height).toBe(290);
  await saved(page, () => panel(page).getByRole("button", { name: "Move to right" }).click(), "/prefs");
  expect((await box(panel(page))).width).toBe(350);
  const at = await box(handle(page));
  await page.mouse.move(at.x + at.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 - 50, 400);
  await page.mouse.up();
  expect((await box(panel(page))).width).toBe(400);
  await page.getByRole("tab", { name: /Overview/ }).click();
  expect(await panel(page).isVisible()).toBe(true);
  await saved(page, () => panel(page).getByRole("button", { name: "Close AI review" }).click(), "/prefs");
  expect(await panel(page).count()).toBe(0);
  await page.reload();
  await toggle(page).waitFor(SLOW);
  expect(await panel(page).count()).toBe(0);
});

test("two reviewers work at the same time, and one can be stopped", async () => {
  await fakeAgent(dir, "claude", `setTimeout(() => {}, 60_000);`);
  await fakeAgent(dir, "codex", waits("go", finding("why 2?")));
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await saved(page, () => panel(page).getByRole("checkbox", { name: "Codex" }).check(), "/reviewers/");
  await panel(page).getByLabel("Focus (optional)").fill("numbers");
  await panel(page).getByRole("button", { name: "Review with 2" }).click();
  await reviewer(page, "Claude Code").getByText("Reviewing").waitFor(SLOW);
  await reviewer(page, "Codex").getByText("Reviewing").waitFor(SLOW);
  await expect.poll(() => existsSync(join(dir, "asked-codex.json")), SLOW).toBe(true);
  expect(await readFile(join(dir, "asked-codex.json"), "utf8")).toContain("numbers");
  await reviewer(page, "Claude Code").getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => reviewer(page, "Claude Code").getByText("Reviewing").count(), SLOW).toBe(0);
  await writeFile(join(dir, "go"), "");
  await reviewer(page, "Codex").getByText("1 comment").waitFor(SLOW);
  await reviewer(page, "Codex").getByText("Fine").waitFor();
  await reviewer(page, "Codex").getByRole("button", { name: "See comments" }).click();
  await page.getByRole("tabpanel", { name: "Overview" }).getByText("why 2?").waitFor();
});

test("a failure is explained and can be put away", async () => {
  await fakeAgent(dir, "claude", `console.error("Please run /login"); process.exit(1);`);
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  await reviewer(page, "Claude Code").getByText("Please run /login").waitFor(SLOW);
  await reviewer(page, "Claude Code").getByRole("button", { name: "Clear result" }).click();
  await expect.poll(() => panel(page).getByText("Please run /login").count(), SLOW).toBe(0);
});

test("with the panel closed, the button says how it goes", async () => {
  await fakeAgent(dir, "claude", waits("go", finding("why 2?")));
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  await reviewer(page, "Claude Code").getByText("Reviewing").waitFor(SLOW);
  await toggle(page).click();
  await page.getByRole("button", { name: "AI review · 1 running" }).waitFor();
  await writeFile(join(dir, "go"), "");
  await page.getByRole("button", { name: "AI review · done" }).click(SLOW);
  await toggle(page).click();
  expect(await toggle(page).innerText()).toBe("AI review");
});

test("remembers who was selected, and needs someone and something to review", async () => {
  await fakeAgent(dir, "claude", "");
  await fakeAgent(dir, "codex", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await saved(page, () => panel(page).getByRole("checkbox", { name: "Claude Code" }).uncheck(), "/reviewers/");
  expect(await panel(page).getByRole("button", { name: /^Review with/ }).isDisabled()).toBe(true);
  await saved(page, () => panel(page).getByRole("checkbox", { name: "Codex" }).check(), "/reviewers/");
  await page.reload();
  await panel(page).getByRole("button", { name: "Review with 1" }).waitFor(SLOW);
  expect(await panel(page).getByRole("checkbox", { name: "Claude Code" }).isChecked()).toBe(false);
  await repo.write("a.ts", "const a = 1;\n");
  await expect.poll(() => panel(page).getByRole("button", { name: /^Review with/ }).isDisabled(), SLOW).toBe(true);
});

test("fits in a narrow window", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await page.setViewportSize({ width: 900, height: 720 });
  const diff = page.locator(".diff-list");
  await expect.poll(async () => (await box(diff)).width, SLOW).toBeGreaterThanOrEqual(200);
  const at = await box(panel(page));
  expect(at.x + at.width).toBeLessThanOrEqual(900);
  expect(at.y + at.height).toBeLessThanOrEqual(720);
  expect((await box(diff)).height).toBeGreaterThan(150);
});
