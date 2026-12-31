import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { addProject } from "../../src/core/config";
import { startBrowser } from "../helpers/browser";
import { makeRepo, runGit, tempDir, type TestRepo } from "../helpers/repo";

let tmp: string;
let browser: Awaited<ReturnType<typeof startBrowser>>;
let repo: TestRepo;
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `const line${i + 1} = "${i + 1}";`);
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
  await repo.write("a.ts", text(numbered(80)));
  await repo.commit("first");
  await addProject(repo.dir);
});
afterEach(async () => {
  await browser.closePages();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

const file = (page: Page, path: string) => page.locator(`section[data-path="${path}"]`);
const waitText = (page: Page, value: string) => page.getByText(value, { exact: false }).first().waitFor();
const topOf = async (page: Page, path: string) => (await file(page, path).boundingBox())!.y;

test("shows projects, worktrees and every changed file with colors", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat/login", "../linked");
  await repo.write("a.ts", text(numbered(80).with(39, 'const changed = "x";')));
  await repo.write("b.ts", "export const b = 1;\n");
  const { page, requests } = await browser.open(repo.dir);
  const nav = page.getByRole("navigation", { name: "Projects" });
  await nav.getByText("feat/login").waitFor();
  expect(await nav.getByRole("button", { name: /^main/ }).innerText()).toContain("2 files");
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor();
  await file(page, "b.ts").getByText("export").waitFor();
  expect(await file(page, "a.ts").locator("tr[data-type=del]").innerText()).toContain('const line40 = "40";');
  expect(await file(page, "a.ts").locator("tr[data-type=add]").innerText()).toContain('const changed = "x";');
  const colors = await file(page, "b.ts").locator("tr[data-type=add] span").evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
  expect(new Set(colors).size).toBeGreaterThan(1);
  await nav.getByText("feat/login").click();
  await waitText(page, "No changes");
  expect(requests.every((u) => u.startsWith("http://127.0.0.1:"))).toBe(true);
  expect(page.url()).not.toContain("token");
});

test("split view, context and full file", async () => {
  await repo.write("a.ts", text(numbered(80).with(39, "const changed = 1;")));
  const { page } = await browser.open(repo.dir);
  const a = file(page, "a.ts");
  await a.getByText("changed", { exact: true }).waitFor();
  expect(await a.getByText('"30"').count()).toBe(0);
  await a.getByRole("button", { name: "Show 20 lines up" }).first().click();
  await a.getByText('"30"').waitFor();
  expect(await a.getByText('"5"').count()).toBe(0);
  await a.getByRole("button", { name: "Full file" }).click();
  await a.getByText('"5"').waitFor();
  await a.getByText('"80"').waitFor();
  const saved = page.waitForResponse((r) => r.url().includes("/prefs") && r.request().method() === "PUT");
  await page.getByRole("button", { name: "Side by side" }).click();
  await a.locator("table[data-view=split]").waitFor();
  await saved;
  await page.reload();
  await file(page, "a.ts").locator("table[data-view=split]").waitFor();
});

test("collapses files, and starts with huge ones collapsed", async () => {
  await repo.write("b.ts", "const small = 1;\n");
  await repo.write("huge.ts", text(numbered(1501)));
  const { page } = await browser.open(repo.dir);
  await file(page, "b.ts").getByText("small").waitFor();
  await file(page, "b.ts").getByRole("button", { name: "Collapse b.ts" }).click();
  expect(await file(page, "b.ts").getByText("small").count()).toBe(0);
  const huge = file(page, "huge.ts");
  expect(await huge.locator("tr").count()).toBe(0);
  await huge.getByRole("button", { name: "Show diff" }).click();
  await huge.getByText('"1501"').waitFor();
});

test("loads only nearby files and jumps to the last one", async () => {
  await Promise.all(Array.from({ length: 200 }, (_, i) => repo.write(`f/${String(i).padStart(3, "0")}.ts`, text(numbered(5)))));
  const { page, requests } = await browser.open(repo.dir);
  await file(page, "f/000.ts").getByText("line1").first().waitFor();
  await page.waitForTimeout(500);
  const loaded = () => requests.filter((u) => u.includes("/file?")).length;
  expect(loaded()).toBeLessThanOrEqual(20);
  const list = page.getByRole("navigation", { name: "Changed files" });
  await list.getByRole("button", { name: /199\.ts/ }).click();
  await file(page, "f/199.ts").getByText("line5").waitFor();
  await page.waitForTimeout(300);
  const box = (await file(page, "f/199.ts").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(721);
  expect(await list.locator("[aria-current=true]").innerText()).toContain("199.ts");
  expect(loaded()).toBeLessThanOrEqual(40);
  await list.getByRole("button", { name: /100\.ts/ }).click();
  await file(page, "f/100.ts").getByText("line5").waitFor();
  await page.waitForTimeout(300);
  const header = (await page.locator(".diff-list").boundingBox())!.y;
  expect(Math.abs((await topOf(page, "f/100.ts")) - header)).toBeLessThan(20);
  await page.locator(".diff-list").hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => list.locator("[aria-current=true]").innerText()).not.toContain("100.ts");
});

test("adds a project with the folder picker of the system", async () => {
  const other = await makeRepo();
  await other.commit("x");
  const { page } = await browser.open(repo.dir);
  const add = page.getByRole("button", { name: "Add project" });
  const headings = page.getByRole("navigation", { name: "Projects" }).getByRole("heading");
  let answer: object = { status: "cancelled" };
  await page.route("**/pick-folder", (r) => r.fulfill({ json: answer }));
  await add.click();
  await expect.poll(() => add.isEnabled()).toBe(true);
  await expect.poll(() => headings.count()).toBe(1);
  expect(await page.getByLabel("Repo folder").count()).toBe(0);
  answer = { status: "picked", path: tmp };
  await add.click();
  await waitText(page, "is not a git repo");
  await page.getByRole("button", { name: "Choose folder" }).waitFor();
  answer = { status: "picked", path: other.dir };
  await page.getByRole("button", { name: "Choose folder" }).click();
  await expect.poll(() => headings.count()).toBe(2);
  expect(await page.getByLabel("Repo folder").count()).toBe(0);
  await other.cleanup();
});

test("adds a project by path when there is no picker, and explains mistakes", async () => {
  const other = await makeRepo();
  await runGit(other.dir, "commit", "-q", "--allow-empty", "-m", "x");
  const { page } = await browser.open(null);
  await page.route("**/pick-folder", (r) => r.fulfill({ json: { status: "unavailable" } }));
  await page.getByRole("button", { name: "Add project" }).click();
  const input = page.getByLabel("Repo folder");
  await input.fill("/nope");
  await input.press("Enter");
  await waitText(page, "The folder /nope does not exist");
  await input.fill(other.dir);
  await input.press("Enter");
  await expect.poll(() => page.getByRole("navigation", { name: "Projects" }).getByRole("heading").count()).toBe(2);
  await other.cleanup();
});

test("changing the base updates the files", async () => {
  await repo.git("branch", "old");
  await repo.write("later.ts", "1\n");
  await repo.commit("later");
  const { page } = await browser.open(repo.dir);
  await waitText(page, "No changes");
  await page.getByLabel("Compare against").selectOption("old");
  await file(page, "later.ts").waitFor();
});

test("code is shown as text, never as html", async () => {
  await repo.write("x.html", `<img src=x onerror="document.title='pwned'">\n`);
  const { page } = await browser.open(repo.dir);
  await file(page, "x.html").getByText("onerror").waitFor();
  expect(await file(page, "x.html").locator("img").count()).toBe(0);
  expect(await page.title()).not.toBe("pwned");
});

test("follows changes on disk without moving the file being read", async () => {
  await repo.write("a.ts", text(numbered(80).with(39, "const changed = 1;")));
  await repo.write("m.ts", text(numbered(60)));
  await repo.write("z.ts", text(numbered(60)));
  const { page } = await browser.open(repo.dir);
  await page.getByRole("navigation", { name: "Changed files" }).getByRole("button", { name: /m\.ts/ }).click();
  await file(page, "m.ts").getByText("line60").waitFor();
  await page.waitForTimeout(300);
  const before = await topOf(page, "m.ts");
  await repo.write("a.ts", text([...numbered(80), ...numbered(30)]));
  await expect.poll(() => file(page, "a.ts").locator("tr[data-type=add]").count(), { timeout: 5_000 }).toBe(30);
  expect(Math.abs((await topOf(page, "m.ts")) - before)).toBeLessThan(2);
  await repo.git("checkout", "a.ts");
  await expect.poll(() => file(page, "a.ts").count(), { timeout: 5_000 }).toBe(0);
  expect(await page.getByRole("navigation", { name: "Changed files" }).getByText("a.ts").count()).toBe(0);
  expect(Math.abs((await topOf(page, "m.ts")) - before)).toBeLessThan(60);
});

test("without the token it explains how to open the app", async () => {
  const { page, server } = await browser.open(null);
  await page.evaluate(() => localStorage.clear());
  await page.goto("about:blank");
  await page.goto(server.url);
  await waitText(page, "Open the app with the");
});

test("marks files as read, and unmarks them when they change", async () => {
  await repo.write("a.ts", text(numbered(80).with(39, "const changed = 1;")));
  await repo.write("b.ts", "const b = 1;\n");
  const { page } = await browser.open(repo.dir);
  const list = page.getByRole("navigation", { name: "Changed files" });
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor();
  await file(page, "a.ts").getByRole("checkbox", { name: "Read" }).check();
  await expect.poll(() => file(page, "a.ts").locator("tr").count()).toBe(0);
  await list.getByText("1 of 2 read").waitFor();
  await page.reload();
  await list.getByText("1 of 2 read").waitFor();
  expect(await file(page, "a.ts").getByRole("checkbox").isChecked()).toBe(true);
  await file(page, "a.ts").getByRole("button", { name: "Expand a.ts" }).click();
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor();
  await file(page, "a.ts").getByRole("button", { name: "Collapse a.ts" }).click();
  await repo.write("a.ts", text(numbered(80).with(39, "const changed = 2;")));
  await file(page, "a.ts").getByText("Changed since you read it").waitFor();
  await file(page, "a.ts").getByText("changed", { exact: true }).waitFor();
  expect(await file(page, "a.ts").getByRole("checkbox").isChecked()).toBe(false);
});

test("panels can be resized and keep their size", async () => {
  await repo.write("b.ts", "const b = 1;\n");
  const { page } = await browser.open(repo.dir);
  await file(page, "b.ts").waitFor();
  const width = async (name: string) => Math.round((await page.getByRole("navigation", { name }).boundingBox())!.width);
  const drag = async (name: string, by: number) => {
    const box = (await page.getByRole("separator", { name }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, 300);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + by, 300, { steps: 4 });
    await page.mouse.up();
  };
  const before = [await width("Projects"), await width("Changed files")];
  await drag("Projects width", 80);
  await drag("Files width", -60);
  expect([await width("Projects"), await width("Changed files")]).toEqual([before[0]! + 80, before[1]! - 60]);
  await page.waitForTimeout(300);
  await page.reload();
  await file(page, "b.ts").waitFor();
  await expect.poll(() => width("Projects")).toBe(before[0]! + 80);
  expect(await width("Changed files")).toBe(before[1]! - 60);
  await drag("Projects width", -900);
  expect(await width("Projects")).toBeGreaterThanOrEqual(150);
  await page.getByRole("separator", { name: "Projects width" }).dblclick();
  expect(await width("Projects")).toBe(before[0]);
});

test("opens a branch and creates worktrees from the project", async () => {
  await repo.git("switch", "-q", "-c", "feat/solo");
  await repo.write("solo.ts", "const solo = 1;\n");
  await repo.commit("solo");
  await repo.git("switch", "-q", "main");
  const { page } = await browser.open(repo.dir);
  const nav = page.getByRole("navigation", { name: "Projects" });
  const dialog = page.getByRole("dialog");
  const add = nav.getByRole("button", { name: "Add branch or worktree to repo" });
  await add.click();
  await dialog.getByLabel("Branch").fill("solo");
  await dialog.getByRole("button", { name: "View feat/solo" }).click();
  await file(page, "solo.ts").getByText("solo", { exact: true }).waitFor();
  await nav.getByRole("button", { name: /^feat\/solo/ }).waitFor();
  await waitText(page, "no worktree");

  await add.click();
  await dialog.getByLabel("Branch").fill("nueva/cosa");
  await dialog.getByRole("button", { name: "Create branch nueva/cosa" }).click();
  const folder = dialog.getByLabel("Folder");
  expect(await folder.inputValue()).toBe(join(repo.dir, "../repo-nueva-cosa"));
  await folder.fill("relativa");
  await dialog.getByRole("button", { name: "Create worktree" }).click();
  await dialog.getByRole("alert").waitFor();
  await folder.fill(join(repo.dir, "../repo-nueva-cosa"));
  await dialog.getByRole("button", { name: "Create worktree" }).click();
  await page.getByRole("heading", { name: "nueva/cosa" }).waitFor();
  expect(await repo.git("worktree", "list")).toContain("repo-nueva-cosa");

  await add.click();
  await dialog.getByRole("button", { name: "Create worktree for feat/solo" }).click();
  await dialog.getByRole("button", { name: "Create worktree", exact: true }).click();
  await page.getByRole("heading", { name: "feat/solo" }).waitFor();
  await expect.poll(() => nav.getByRole("button", { name: /^feat\/solo/ }).count()).toBe(1);
});

test("follows a branch when a worktree for it is created elsewhere, and can be taken off the list", async () => {
  await repo.git("branch", "feat");
  await repo.git("branch", "otra");
  const { page } = await browser.open(repo.dir);
  const nav = page.getByRole("navigation", { name: "Projects" });
  for (const name of ["otra", "feat"]) {
    await nav.getByRole("button", { name: "Add branch or worktree to repo" }).click();
    await page.getByRole("dialog").getByRole("button", { name: `View ${name}` }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
  }
  await repo.git("worktree", "add", "-q", "../w-feat", "feat");
  await repo.write("../w-feat/nuevo.ts", "const nuevo = 1;\n");
  await file(page, "nuevo.ts").waitFor();
  await expect.poll(() => nav.getByRole("button", { name: /^feat/ }).getAttribute("aria-current"), { timeout: 8_000 }).toBe("true");
  await nav.getByRole("button", { name: "Remove otra from the list" }).click();
  await expect.poll(() => nav.getByRole("button", { name: /^otra/ }).count()).toBe(0);
  expect(await repo.git("branch", "--list", "otra")).toContain("otra");
});

test("filters projects, branches and worktrees by name", async () => {
  await repo.git("worktree", "add", "-q", "-b", "feat/login", "../w-login");
  await repo.git("worktree", "add", "-q", "-b", "fix/timeout", "../w-timeout");
  const { page } = await browser.open(repo.dir);
  const nav = page.getByRole("navigation", { name: "Projects" });
  const search = nav.getByRole("searchbox", { name: "Search projects and branches" });
  const shown = async () => (await nav.locator(".worktree .branch").allInnerTexts()).sort();
  await expect.poll(shown).toEqual(["feat/login", "fix/timeout", "main"]);
  await search.fill("LOGIN feat");
  expect(await shown()).toEqual(["feat/login"]);
  await search.fill("w-time"); // the folder of the worktree
  expect(await shown()).toEqual(["fix/timeout"]);
  await search.fill("rep"); // the name of the project shows all of it
  expect(await shown()).toEqual(["feat/login", "fix/timeout", "main"]);
  await search.fill("nothing like this");
  await nav.getByText("Nothing matches").waitFor();
  await page.getByRole("heading", { name: "main" }).waitFor(); // what was open stays open
  await search.press("Escape");
  expect(await shown()).toHaveLength(3);
});

test("filters the file list by name or path, and Enter goes to the first match", async () => {
  await repo.write("src/api/users.ts", text(numbered(60)));
  await repo.write("src/ui/users.tsx", text(numbered(60)));
  await repo.write("src/ui/zeta.ts", text(numbered(60)));
  const { page } = await browser.open(repo.dir);
  const list = page.getByRole("navigation", { name: "Changed files" });
  const search = list.getByRole("searchbox", { name: "Search files" });
  const shown = () => list.locator(".file-scroll button").evaluateAll((all) => all.map((b) => b.getAttribute("title")));
  await expect.poll(shown).toHaveLength(3);
  await search.fill("Users");
  expect(await shown()).toEqual(["src/api/users.ts", "src/ui/users.tsx"]);
  await search.fill("ui zeta");
  expect(await shown()).toEqual(["src/ui/zeta.ts"]);
  expect((await search.boundingBox())!.width).toBeGreaterThan(150);
  expect(await page.locator("section.file").count()).toBe(3); // the diff still has every file
  await search.press("Enter");
  await expect.poll(() => list.locator("[aria-current=true]").getAttribute("title")).toBe("src/ui/zeta.ts");
  await search.fill("nope");
  await list.getByText("No file matches").waitFor();
  await search.press("Escape");
  expect(await shown()).toHaveLength(3);
});

test("everything in the bars can be reached in a small window", async () => {
  await repo.write("b.ts", "const b = 1;\n");
  const { page } = await browser.open(repo.dir);
  await file(page, "b.ts").waitFor();
  await page.setViewportSize({ width: 760, height: 600 });
  for (const target of [page.getByRole("button", { name: /^AI review/ }), page.getByRole("button", { name: "Side by side" }), page.getByLabel("Compare against"), page.getByRole("tab", { name: /Overview/ })]) {
    const box = (await target.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(760);
  }
  await page.getByRole("tab", { name: /Overview/ }).click();
  expect(await page.getByRole("button", { name: "Side by side" }).count()).toBe(0); // there is no diff there
});

test("panels can be minimized and stay that way", async () => {
  await repo.write("b.ts", "const b = 1;\n");
  const { page } = await browser.open(repo.dir);
  await file(page, "b.ts").waitFor();
  const width = async (name: string) => (await page.getByRole("navigation", { name }).boundingBox())!.width;
  const diff = async () => (await file(page, "b.ts").boundingBox())!.width;
  const before = [await width("Projects"), await width("Changed files"), await diff()];
  await page.getByRole("button", { name: "Minimize projects" }).click();
  await page.getByRole("button", { name: "Minimize files" }).click();
  await expect.poll(() => width("Projects")).toBeLessThan(45);
  expect(await width("Changed files")).toBeLessThan(45);
  expect(await diff()).toBeGreaterThan(before[2]! + 350);
  expect(await page.getByRole("separator").count()).toBe(0);
  await page.waitForTimeout(300);
  await page.reload();
  await expect.poll(() => width("Projects")).toBeLessThan(45);
  await expect.poll(() => width("Changed files")).toBeLessThan(45);
  await page.getByRole("button", { name: "Show projects" }).click();
  await page.getByRole("button", { name: "Show files" }).click();
  expect([await width("Projects"), await width("Changed files"), await diff()]).toEqual(before);
});

test("opens a terminal in the worktree, and says when it could not", async () => {
  const { page } = await browser.open(repo.dir);
  const asked: string[] = [];
  let status = 200;
  await page.route("**/terminal", (r) => {
    asked.push(r.request().method());
    return r.fulfill({ status, json: status === 200 ? null : { error: "We could not open a terminal." } });
  });
  const button = page.getByRole("button", { name: "Terminal" });
  await button.click();
  await expect.poll(() => asked).toEqual(["POST"]);
  status = 500;
  const dialog = page.waitForEvent("dialog");
  const click = button.click();
  const shown = await dialog;
  expect(shown.message()).toContain("could not open a terminal");
  await shown.accept();
  await click;
  await repo.git("branch", "feat");
  await page.getByRole("button", { name: "Add branch or worktree to repo" }).click();
  await page.getByRole("button", { name: "View feat" }).click();
  await page.getByRole("heading", { name: "feat" }).waitFor();
  expect(await button.count()).toBe(0);
});
