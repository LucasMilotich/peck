import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { addProject } from "../../src/core/config";
import { KNOWN_SERVERS } from "../../src/server/local-llm";
import { answer, fakeAgent, fakeOpencode } from "../helpers/agent";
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
  KNOWN_SERVERS.length = 0; // not the ones of whoever runs the tests
});
afterEach(async () => {
  for (const server of localServers.splice(0)) server.close().closeAllConnections();
  await browser.closePages();
  vi.unstubAllEnvs();
  await repo.cleanup();
});

const localServers: http.Server[] = [];
async function localServer(...models: string[]): Promise<string> {
  const server = http.createServer((_, res) => res.end(JSON.stringify({ data: models.map((id) => ({ id })) })));
  localServers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const SLOW = { timeout: 8_000 };
const toggle = (page: Page) => page.getByRole("button", { name: /^AI review/ });
const panel = (page: Page) => page.getByRole("complementary", { name: "AI review" });
const reviewer = (page: Page, name: string) => panel(page).getByRole("listitem").filter({ hasText: name });
const handle = (page: Page) => page.getByRole("separator", { name: "AI review size" });
const box = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
const finding = (body: string) => answer({ summary: "Fine", comments: [{ path: "a.ts", side: "new", startLine: 1, endLine: 1, body }] });
/** Answers once the test creates the file. */
const waits = (file: string, then: string) => `const wait = () => fs.existsSync(${JSON.stringify(join(dir, file))}) ? (() => { ${then} })() : setTimeout(wait, 20); wait();`;
/** Every change that is saved needs it: otherwise the next one could take its answer as its own. */
async function saved(page: Page, action: () => Promise<unknown>, path: string) {
  await Promise.all([page.waitForResponse((r) => r.url().includes(path) && r.request().method() !== "GET"), action()]);
}

test("the panel opens, moves and changes its size, and is as it was after reloading", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await saved(page, () => toggle(page).click(), "/prefs");
  expect(await toggle(page).getAttribute("aria-expanded")).toBe("true");
  const right = await box(panel(page));
  expect(right.width).toBe(340);
  expect(right.x + right.width).toBe(1280);
  await handle(page).focus();
  await saved(page, () => page.keyboard.press("ArrowLeft"), "/prefs");
  expect((await box(panel(page))).width).toBe(350);
  await saved(page, () => panel(page).getByRole("button", { name: "Move to bottom" }).click(), "/prefs");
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
  await saved(page, () => page.mouse.up(), "/prefs");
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
  await reviewer(page, "Codex").getByRole("button", { name: "Show details" }).click();
  for (const name of ["See comments", "Clear result", "Hide details"]) // their text fits in one line
    expect((await reviewer(page, "Codex").getByRole("button", { name }).boundingBox())!.height).toBeLessThan(35);
  await reviewer(page, "Codex").getByRole("button", { name: "See comments" }).click();
  await page.getByRole("tabpanel", { name: "Overview" }).getByText("why 2?").waitFor();
});

test("shows what a reviewer is doing, if you want to see it", async () => {
  const read = (file: string) => `console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: process.cwd() + "/${file}" } }] } }));`;
  await fakeAgent(dir, "claude", `${read("a.ts")} ${waits("more", `${read("b.ts")} setTimeout(() => {}, 60_000);`)}`);
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  const row = reviewer(page, "Claude Code").first();
  await row.getByText(/Reviewing · 0:0\d/).waitFor(SLOW);
  expect(await row.getByText("Reading a.ts").count()).toBe(0);
  await row.getByRole("button", { name: "Show details" }).click();
  await row.getByText("Reading a.ts").waitFor(SLOW);
  await writeFile(join(dir, "more"), "");
  await row.getByText("Reading b.ts").waitFor(SLOW);
  await row.getByRole("button", { name: "Hide details" }).click();
  expect(await row.getByText("Reading b.ts").count()).toBe(0);
});

test("without a session, it signs in and goes on with the review", async () => {
  const session = JSON.stringify(join(dir, "session"));
  await fakeAgent(dir, "claude", `
    if (process.argv[2] === "auth") { const wait = () => fs.existsSync(${JSON.stringify(join(dir, "go"))}) ? fs.writeFileSync(${session}, "") : setTimeout(wait, 20); wait(); }
    else if (!fs.existsSync(${session})) { console.log("Not logged in · Please run /login"); process.exit(1); }
    else { ${finding("why 2?")} }`);
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByLabel("Focus (optional)").fill("numbers");
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  const row = reviewer(page, "Claude Code").first();
  await row.getByText("You are not signed in to Claude Code.").waitFor(SLOW);
  expect(await row.getByText("/login").count()).toBe(0);
  await row.getByRole("button", { name: "Sign in" }).click();
  await row.getByText("Finish in the browser").waitFor(SLOW);
  await row.getByRole("button", { name: "Cancel" }).click();
  await row.getByRole("button", { name: "Sign in" }).click(SLOW);
  await row.getByText("Finish in the browser").waitFor(SLOW);
  await writeFile(join(dir, "go"), "");
  await row.getByText("1 comment").waitFor(SLOW);
  expect(JSON.parse(await readFile(join(dir, "asked.json"), "utf8")).prompt).toContain("numbers");
});

test("a failure is explained and can be put away", async () => {
  await fakeAgent(dir, "claude", `console.error("The settings are broken"); process.exit(1);`);
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  await reviewer(page, "Claude Code").getByText("The settings are broken").waitFor(SLOW);
  await reviewer(page, "Claude Code").getByRole("button", { name: "Clear result" }).click();
  await expect.poll(() => panel(page).getByText("The settings are broken").count(), SLOW).toBe(0);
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

test("the diff can be read in a narrow window", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  const diff = page.locator(".diff-list");
  for (const width of [900, 1000, 1100]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => (await box(diff)).width, SLOW).toBeGreaterThanOrEqual(360);
    const at = await box(panel(page));
    expect(at.x + at.width).toBeLessThanOrEqual(width);
    expect(at.y + at.height).toBeLessThanOrEqual(720);
    expect((await box(diff)).height).toBeGreaterThan(150);
  }
});

const form = (page: Page) => panel(page).getByRole("form");
const add = (page: Page) => panel(page).getByRole("button", { name: "Add reviewer" }).click();
const skill = (page: Page, name: string) => form(page).getByRole("listitem").filter({ hasText: name });

test("sets up a reviewer of OpenCode with its model, agent and skills", async () => {
  await fakeOpencode(dir, {
    models: ["z/glm", "z/other"],
    skills: [{ name: "safe", description: "Looks for holes", location: "/x/safe/SKILL.md", content: "own text" }],
    config: { agent: { strict: { description: "Hard", prompt: "Be strict." } } },
  }, finding("hm"));
  await repo.write(".opencode/skill/rules/SKILL.md", "---\nname: rules\ndescription: House rules\n---\n<b>bold</b> text\n");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await form(page).getByLabel("Tool").selectOption("opencode");
  await skill(page, "safe").waitFor(SLOW);
  expect(await form(page).locator("datalist option").evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))).toEqual(["z/glm", "z/other"]);
  await form(page).getByLabel("Name").fill("GLM");
  await form(page).getByLabel("Model").fill("z/glm");
  await form(page).getByLabel("Agent").selectOption({ label: "strict" });
  await form(page).getByRole("button", { name: "View agent" }).click();
  await form(page).getByText("Be strict.").waitFor();
  await skill(page, "safe").getByRole("checkbox").check();
  const rules = skill(page, "rules");
  expect(await rules.getByRole("checkbox").isChecked()).toBe(false);
  await rules.getByText("from this project").waitFor();
  await rules.getByRole("button", { name: "View" }).click();
  await rules.getByText("<b>bold</b> text").waitFor(); // as text, not as part of the page
  await rules.getByRole("checkbox").check();
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "GLM").getByText("OpenCode · z/glm").waitFor();
  await panel(page).getByRole("checkbox", { name: "OpenCode" }).uncheck();
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  await reviewer(page, "GLM").getByText("1 comment").waitFor(SLOW);
  const { args, prompt, env } = JSON.parse(await readFile(join(dir, "asked.json"), "utf8"));
  expect(args).toEqual(["run", "--agent", "peck-reviewer", "-m", "z/glm"]);
  expect(prompt).toContain("Use these skills for this review: safe, rules.");
  expect(env.OPENCODE_CONFIG_CONTENT).toContain("Be strict.");
});

test("when a change is not saved, the panel ends up showing what is, with the changes made meanwhile", async () => {
  await fakeAgent(dir, "claude", "");
  await fakeAgent(dir, "codex", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  const check = (name: string) => panel(page).getByRole("checkbox", { name });
  await check("Codex").waitFor(SLOW);
  let writes = 0;
  await page.route("**/api/reviewers/*", async (route) => {
    const first = writes++ === 0;
    await new Promise((r) => setTimeout(r, first ? 300 : 800)); // the second is still being saved when the first fails
    await (first ? route.abort() : route.continue());
  });
  await check("Claude Code").uncheck();
  await saved(page, () => check("Codex").check(), "/reviewers/");
  await panel(page).getByRole("alert").waitFor();
  await expect.poll(() => check("Claude Code").isChecked(), SLOW).toBe(true);
  await page.waitForTimeout(300);
  expect(await check("Codex").isChecked()).toBe(true);
});

test("the overview can show only what one wrote, and See comments opens it that way", async () => {
  await fakeAgent(dir, "claude", finding("from claude"));
  await fakeAgent(dir, "codex", finding("from codex"));
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await saved(page, () => panel(page).getByRole("checkbox", { name: "Codex" }).check(), "/reviewers/");
  await panel(page).getByRole("button", { name: "Review with 2" }).click();
  await reviewer(page, "Claude Code").getByRole("button", { name: "See comments" }).waitFor(SLOW);
  await reviewer(page, "Codex").getByRole("button", { name: "See comments" }).click(SLOW);
  const overview = page.getByRole("tabpanel", { name: "Overview" });
  const writers = overview.getByRole("group", { name: "Written by" });
  await overview.getByText("from codex").waitFor();
  expect(await overview.getByText("from claude").count()).toBe(0);
  expect(await writers.getByRole("button", { name: "Codex 1" }).getAttribute("aria-pressed")).toBe("true");

  await reviewer(page, "Claude Code").getByRole("button", { name: "See comments" }).click();
  await overview.getByText("from claude").waitFor();
  expect(await overview.getByText("from codex").count()).toBe(0);
  page.once("dialog", (d) => void d.accept());
  await overview.getByRole("button", { name: "Delete" }).click(); // the last one: it says so, and does not jump to the others
  await overview.getByText("No open comments of Claude Code").waitFor();
  await writers.getByRole("button", { name: /^Everyone/ }).click();
  await overview.getByText("from codex").waitFor();
});

test("many agents can be searched", async () => {
  await fakeAgent(dir, "claude", "");
  await mkdir(join(dir, ".claude/agents"), { recursive: true });
  for (const [name, description] of [["ana", "Security holes"], ["bob", "Speed"], ["cid", "Style"], ["dan", "Security of data"], ["eve", "Tests"]])
    await writeFile(join(dir, `.claude/agents/${name}.md`), `---\nname: ${name}\ndescription: ${description}\n---\nx`);
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  const search = form(page).getByRole("searchbox", { name: "Search agents" });
  await search.fill("security", SLOW);
  const found = form(page).getByRole("list", { name: "Agents found" }).getByRole("button");
  await expect.poll(() => found.count()).toBe(2);
  await search.fill("nobody");
  await form(page).getByText("No agent matches").waitFor();
  await search.fill("security");
  await found.filter({ hasText: "dan" }).click();
  expect(await form(page).getByRole("combobox", { name: "Agent" }).locator("option:checked").innerText()).toBe("dan");
  expect(await search.inputValue()).toBe("");
  await search.fill("speed");
  await search.press("Enter"); // the first one
  expect(await form(page).getByRole("combobox", { name: "Agent" }).locator("option:checked").innerText()).toBe("bob");
});

test("many skills can be searched", async () => {
  await fakeAgent(dir, "claude", "");
  for (let i = 0; i < 12; i++) {
    await mkdir(join(dir, `.claude/skills/skill-${i}`), { recursive: true });
    await writeFile(join(dir, `.claude/skills/skill-${i}/SKILL.md`), `---\nname: skill-${i}\ndescription: ${i === 7 ? "Looks for holes" : "Other"}\n---\nx`);
  }
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await skill(page, "skill-3").waitFor(SLOW);
  await skill(page, "skill-3").getByRole("checkbox").check();
  await form(page).getByRole("searchbox", { name: "Search skills" }).fill("holes");
  await expect.poll(() => form(page).getByRole("checkbox").count()).toBe(1);
  await form(page).getByRole("searchbox", { name: "Search skills" }).press("Enter"); // it does not save the form
  await skill(page, "skill-7").getByRole("checkbox").check();
  await form(page).getByText("2 chosen").waitFor();
});

test("says what each tool does not let you choose", async () => {
  await fakeAgent(dir, "gemini", "");
  await fakeAgent(dir, "codex", "");
  await mkdir(join(dir, ".gemini/skills/fast"), { recursive: true });
  await writeFile(join(dir, ".gemini/skills/fast/SKILL.md"), "Be fast.");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await form(page).getByLabel("Tool").selectOption("gemini");
  await form(page).getByText("Gemini CLI decides which ones to use.").waitFor(SLOW);
  await skill(page, "fast").getByRole("button", { name: "View" }).click();
  await form(page).getByText("Be fast.").waitFor();
  expect(await form(page).getByRole("checkbox").count()).toBe(0);
  await form(page).getByLabel("Tool").selectOption("codex");
  await form(page).getByText("Codex does not let you choose an agent.").waitFor(SLOW);
  expect(await form(page).getByLabel("Tool").locator("option", { hasText: "Claude Code (not installed)" }).getAttribute("disabled")).not.toBeNull();
});

test("sets up a server on this computer", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await form(page).getByLabel("Tool").selectOption("local");
  await form(page).getByLabel("Name").fill("Home");
  await form(page).getByLabel("Address").fill("localhost");
  await form(page).getByLabel("Model").fill("qwen");
  await form(page).getByRole("button", { name: "Save" }).click();
  await form(page).getByRole("alert").getByText("Enter the address").waitFor();
  expect(await form(page).getByLabel("Model").inputValue()).toBe("qwen");
  await form(page).getByLabel("Address").fill("http://localhost:1");
  await form(page).getByText("Your code will be sent to http://localhost:1").waitFor();
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "Home").getByText("Local server · qwen").waitFor();
});

const options = (page: Page) => form(page).getByLabel("Model").locator("option:not([value=''])").allInnerTexts();

test("finds the server on this computer and offers its models", async () => {
  await fakeAgent(dir, "claude", "");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await form(page).getByLabel("Tool").selectOption("local");
  await form(page).getByText("No server was found").waitFor(SLOW);
  const url = await localServer("gemma", "qwen");
  KNOWN_SERVERS.push({ name: "Ollama", url });
  await form(page).getByRole("button", { name: "Search again" }).click();
  await expect.poll(() => form(page).getByLabel("Address").inputValue(), SLOW).toBe(url);
  await expect.poll(() => options(page), SLOW).toEqual(["gemma", "qwen"]);
  await form(page).getByLabel("Model").selectOption("qwen");
  await form(page).getByLabel("Name").fill("Home");
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "Home").getByText("Local server · qwen").waitFor();
});

test("with several servers you choose one, and its models follow the address", async () => {
  await fakeAgent(dir, "claude", "");
  const [ollama, studio, other] = [await localServer("qwen"), await localServer("gemma"), await localServer("phi")];
  KNOWN_SERVERS.push({ name: "Ollama", url: ollama }, { name: "LM Studio", url: studio });
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await add(page);
  await form(page).getByLabel("Tool").selectOption("local");
  await form(page).getByRole("button", { name: "LM Studio" }).click(SLOW);
  expect(await form(page).getByLabel("Address").inputValue()).toBe(studio);
  await expect.poll(() => options(page), SLOW).toEqual(["gemma"]);
  await form(page).getByLabel("Address").fill(other);
  await expect.poll(() => options(page), SLOW).toEqual(["phi"]);
});

test("a saved model that the server no longer has can be seen and changed", async () => {
  await fakeAgent(dir, "claude", "");
  const url = await localServer("qwen");
  const { page, server } = await browser.open(repo.dir);
  await server.call("POST", "/api/reviewers", { name: "Home", tool: "local", model: "old", url, selected: true, own: { agent: null, skills: [] }, project: {} });
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Edit Home" }).click();
  await expect.poll(() => options(page), SLOW).toEqual(["old (not found)", "qwen"]);
  expect(await form(page).getByLabel("Model").inputValue()).toBe("old");
});

test("chooses an agent and a skill of a plugin", async () => {
  await fakeAgent(dir, "claude", "");
  await mkdir(join(dir, "tools/agents"), { recursive: true });
  await mkdir(join(dir, "tools/skills/safe"), { recursive: true });
  await mkdir(join(dir, ".claude/plugins"), { recursive: true });
  await writeFile(join(dir, "tools/agents/strict.md"), "---\nname: strict\ndescription: Hard to please\n---\nBe strict.\n");
  await writeFile(join(dir, "tools/skills/safe/SKILL.md"), "x");
  await writeFile(join(dir, ".claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: { "tools@shop": [{ scope: "user", installPath: join(dir, "tools") }] } }));
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Edit Claude Code" }).click();
  const agent = form(page).getByLabel("Agent");
  await skill(page, "tools:safe").getByText("from a plugin").waitFor(SLOW);
  expect(await agent.locator("optgroup").evaluateAll((g) => g.map((x) => (x as HTMLOptGroupElement).label))).toEqual(["From your plugins"]);
  await agent.selectOption({ label: "tools:strict" });
  await form(page).getByText("Hard to please").waitFor();
  await skill(page, "tools:safe").getByRole("checkbox").check();
  await form(page).getByRole("button", { name: "Save" }).click();
  await panel(page).getByRole("button", { name: "Edit Claude Code" }).click();
  await form(page).getByText("Hard to please").waitFor(SLOW);
  expect(await agent.locator("option:checked").innerText()).toBe("tools:strict");
  expect(await skill(page, "tools:safe").getByRole("checkbox").isChecked()).toBe(true);
});

test("chooses the agent and the skills next to the reviewer, right before the review", async () => {
  await fakeAgent(dir, "claude", finding("hm"));
  await mkdir(join(dir, ".claude/agents"), { recursive: true });
  await mkdir(join(dir, ".claude/skills/safe"), { recursive: true });
  await writeFile(join(dir, ".claude/agents/strict.md"), "---\nname: strict\ndescription: Hard to please\n---\nBe strict.\n");
  await writeFile(join(dir, ".claude/skills/safe/SKILL.md"), "x");
  await repo.write(".claude/skills/rules/SKILL.md", "x");
  const { page } = await browser.open(repo.dir);
  await page.route("**/api/reviewers/*", async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.continue(); }); // slow to save
  await toggle(page).click();
  const row = reviewer(page, "Claude Code").first();
  await row.getByRole("button", { name: "No agent · no skills" }).click();
  await row.getByRole("combobox").selectOption({ label: "strict" }, SLOW);
  await row.getByText("Hard to please").waitFor();
  await row.getByRole("checkbox", { name: "safe" }).check();
  await row.getByRole("checkbox", { name: "rules" }).check();
  await panel(page).getByRole("button", { name: "Review with 1" }).click(); // without waiting for them to be saved
  await row.getByText("1 comment").waitFor(SLOW);
  const { args, prompt } = JSON.parse(await readFile(join(dir, "asked.json"), "utf8"));
  expect(args.join(" ")).toContain("Be strict.");
  expect(prompt).toContain("Use these skills for this review: safe, peck:rules.");
  await page.reload();
  await row.getByRole("button", { name: "strict · 2 skills" }).waitFor(SLOW);
  await saved(page, () => row.getByRole("checkbox", { name: "Claude Code" }).uncheck(), "/reviewers/");
  expect(await row.getByRole("button", { name: "strict · 2 skills" }).count()).toBe(0);
});

test("a choice that could not be saved is not used for a review", async () => {
  await fakeAgent(dir, "claude", "");
  await mkdir(join(dir, ".claude/skills/safe"), { recursive: true });
  await writeFile(join(dir, ".claude/skills/safe/SKILL.md"), "x");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  const row = reviewer(page, "Claude Code").first();
  await row.getByRole("button", { name: "No agent · no skills" }).click();
  await page.route("**/api/reviewers/*", async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.abort(); });
  await row.getByRole("checkbox", { name: "safe" }).check(SLOW);
  await panel(page).getByRole("button", { name: "Review with 1" }).click();
  await panel(page).getByRole("alert").waitFor();
  await row.getByRole("button", { name: "No agent · no skills" }).waitFor(); // as it is saved
  expect(existsSync(join(dir, "asked.json"))).toBe(false);
});

test("only the tools that let you choose show it", async () => {
  await fakeAgent(dir, "codex", "");
  await fakeAgent(dir, "gemini", "");
  await mkdir(join(dir, ".claude/agents"), { recursive: true });
  await writeFile(join(dir, ".claude/agents/strict.md"), "---\nname: strict\n---\nBe strict.\n");
  const { page, server } = await browser.open(repo.dir);
  await server.call("GET", "/api/reviewers"); // creates the initial ones
  await server.call("POST", "/api/reviewers", { name: "Home", tool: "local", model: "m", url: "http://localhost:1", selected: true, own: { agent: null, skills: [] }, project: {} });
  for (const { id } of (await server.call("GET", "/api/reviewers")).body.reviewers) await server.call("PUT", `/api/reviewers/${id}`, { selected: true });
  await toggle(page).click();
  await reviewer(page, "Codex").getByRole("button", { name: "No skills" }).waitFor(SLOW);
  expect(await reviewer(page, "Gemini CLI").getByRole("button", { name: /skills/ }).count()).toBe(0);
  await reviewer(page, "Home").getByRole("button", { name: "No agent · no skills" }).click();
  await reviewer(page, "Home").getByRole("combobox").selectOption({ label: "strict" }, SLOW);
  await reviewer(page, "Home").getByText("keeps its own model").waitFor();
});

test("chooses the model from a list, or writes another", async () => {
  await fakeAgent(dir, "codex", "");
  await mkdir(join(dir, ".codex"), { recursive: true });
  await writeFile(join(dir, ".codex/models_cache.json"), JSON.stringify({ models: [{ slug: "new", visibility: "list", priority: 1 }, { slug: "mini", visibility: "list", priority: 2 }] }));
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  const edit = () => panel(page).getByRole("button", { name: "Edit Codex" }).click();
  const model = form(page).getByPlaceholder("The one Codex uses");
  await edit();
  const list = form(page).locator("select[name=model]");
  await list.waitFor(SLOW);
  await expect.poll(() => list.locator("option").allInnerTexts(), SLOW).toEqual(["The one Codex uses", "new", "mini", "Another…"]);
  await list.selectOption("mini");
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "Codex").getByText("mini").waitFor();
  await edit();
  await list.waitFor(SLOW);
  expect(await list.inputValue()).toBe("mini");
  await list.selectOption({ label: "Another…" }, SLOW);
  await model.fill("special");
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "Codex").getByText("special").waitFor();
  await edit();
  await list.waitFor(SLOW);
  await expect.poll(() => list.locator("option:checked").innerText(), SLOW).toBe("special (not in the list)");
});

test("edits and deletes a reviewer, and another tool starts from zero", async () => {
  await fakeAgent(dir, "claude", "");
  await fakeAgent(dir, "codex", "");
  await mkdir(join(dir, ".claude/skills/safe"), { recursive: true });
  await writeFile(join(dir, ".claude/skills/safe/SKILL.md"), "x");
  const { page } = await browser.open(repo.dir);
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Edit Claude Code" }).click();
  await form(page).getByLabel("Name").fill("Opus");
  await form(page).locator("select[name=model]").selectOption("opus", SLOW);
  await skill(page, "safe").getByRole("checkbox").check();
  await form(page).getByRole("button", { name: "Save" }).click();
  await panel(page).getByRole("button", { name: "Edit Opus" }).click();
  await skill(page, "safe").waitFor(SLOW);
  expect(await skill(page, "safe").getByRole("checkbox").isChecked()).toBe(true);
  await form(page).getByLabel("Tool").selectOption("codex");
  expect(await form(page).getByLabel("Model").inputValue()).toBe("");
  await form(page).getByLabel("Tool").selectOption("claude");
  await skill(page, "safe").waitFor(SLOW);
  expect(await skill(page, "safe").getByRole("checkbox").isChecked()).toBe(false);
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await reviewer(page, "Opus").getByText("Claude Code · opus").waitFor();
  await panel(page).getByRole("button", { name: "Edit Opus" }).click();
  page.once("dialog", (d) => void d.dismiss());
  await form(page).getByRole("button", { name: "Delete" }).click();
  expect(await form(page).count()).toBe(1);
  page.once("dialog", (d) => void d.accept());
  await form(page).getByRole("button", { name: "Delete" }).click();
  await reviewer(page, "Codex").waitFor();
  expect(await reviewer(page, "Opus").count()).toBe(0);
});

test("a skill that is gone can be seen and taken off", async () => {
  await fakeAgent(dir, "claude", "");
  const { page, server } = await browser.open(repo.dir);
  await server.call("POST", "/api/reviewers", { name: "Old", tool: "claude", model: "", url: "", selected: true, own: { agent: "lost", skills: ["gone"] }, project: {} });
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "Edit Old" }).click();
  await skill(page, "gone").getByText("not found").waitFor(SLOW);
  await skill(page, "gone").getByRole("checkbox").click();
  expect(await form(page).getByLabel("Agent").locator("option:checked").innerText()).toBe("lost (not found)");
  await form(page).getByRole("button", { name: "Save" }).click();
  await reviewer(page, "Old").waitFor();
  expect((await server.call("GET", "/api/reviewers")).body.reviewers[0].own).toEqual({ agent: "lost", skills: [] });
});
