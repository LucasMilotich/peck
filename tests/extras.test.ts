import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listExtras } from "../src/server/extras";
import { fakeOpencode } from "./helpers/agent";
import { tempDir } from "./helpers/repo";

let dir: string;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  project = join(dir, "code/repo");
  await mkdir(project, { recursive: true });
  vi.stubEnv("HOME", dir);
  vi.stubEnv("CODEX_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
}
const md = (name: string, body = "Do it.") => `---\nname: ${name}\ndescription: About ${name}\n---\n${body}\n`;
const brief = (list: { name: string; origin: string }[] | null) => list?.map((e) => `${e.origin}:${e.name}`).sort();

test("Claude Code: skills and agents of the user and of the project", async () => {
  await put(".claude/skills/safe/SKILL.md", md("safe", "Look for holes."));
  await put(".claude/agents/team/strict.md", "---\nname: strict\ndescription: Hard to please\nmodel: opus\ntools: Bash\n---\nBe strict.\n");
  await put("code/repo/.claude/skills/rules/SKILL.md", md("rules"));
  await put("code/repo/.claude/agents/local.md", md("local"));
  const extras = await listExtras("claude", project);
  expect(brief(extras.skills)).toEqual(["own:safe", "project:rules"]);
  expect(extras.skills![0]).toMatchObject({ description: "About safe", path: join(dir, ".claude/skills/safe/SKILL.md"), text: expect.stringContaining("Look for holes.") });
  expect(brief(extras.agents)).toEqual(["own:strict", "project:local"]);
  expect(extras.agents![0]).toMatchObject({ description: "Hard to please", model: "opus", text: "Be strict." });
  expect(extras.canPickSkills).toBe(true);
});

const installed = (plugins: Record<string, { scope: string; installPath: string }[]>) => put(".claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins }));

test("Claude Code: skills and agents of the installed plugins, wherever they were installed", async () => {
  await put(".claude/agents/strict.md", md("strict"));
  await put("cache/tools/1/agents/strict.md", "---\nname: strict\ndescription: Hard\nmodel: opus\n---\nBe strict.\n");
  await put("cache/tools/1/skills/safe/SKILL.md", md("safe"));
  await put("cache/tools/old/agents/old.md", md("old"));
  await put("cache/dev/1/agents/strict.md", md("strict"));
  await put(".claude/plugins/marketplaces/shop/plugins/other/agents/no.md", md("not-installed"));
  await installed({
    "tools@shop": [{ scope: "project", installPath: join(dir, "cache/tools/old") }, { scope: "user", installPath: join(dir, "cache/tools/1") }],
    "dev@shop": [{ scope: "project", installPath: join(dir, "cache/dev/1") }],
    "gone@shop": [{ scope: "user", installPath: join(dir, "cache/gone") }],
  });
  const { agents, skills } = await listExtras("claude", project);
  expect(brief(agents)).toEqual(["own:dev:strict", "own:strict", "own:tools:strict"]);
  expect(agents!.find((a) => a.name === "tools:strict")).toMatchObject({ plugin: "tools", description: "Hard", model: "opus", text: "Be strict." });
  expect(skills).toMatchObject([{ name: "tools:safe", plugin: "tools", origin: "own", path: join(dir, "cache/tools/1/skills/safe/SKILL.md") }]);
});

test.each(["not json", "null", '{"plugins":[]}', '{"plugins":{"a@b":null,"c@d":[null],"e@f":[{"installPath":3}]}}'])("a damaged list of plugins does not hide the rest: %s", async (text) => {
  await put(".claude/agents/mine.md", md("mine"));
  await put(".claude/plugins/installed_plugins.json", text);
  expect(brief((await listExtras("claude", project)).agents)).toEqual(["own:mine"]);
});

test("Codex: skills only", async () => {
  await put(".codex/skills/a/SKILL.md", md("a"));
  await put(".agents/skills/b/SKILL.md", md("b"));
  await put("code/repo/.agents/skills/c/SKILL.md", md("c"));
  await put("code/repo/.codex/skills/d/SKILL.md", md("d"));
  const extras = await listExtras("codex", project);
  expect(brief(extras.skills)).toEqual(["own:a", "own:b", "project:c", "project:d"]);
  expect(extras.agents).toBeNull();
});

test("Codex: the models of the account, as Codex itself saved them", async () => {
  expect((await listExtras("codex", null)).models).toEqual([]);
  const model = (slug: unknown, priority: number, visibility = "list") => ({ slug, priority, visibility });
  await put(".codex/models_cache.json", JSON.stringify({ models: [model("old", 9), model("inner", 1, "hide"), model("new", 2), model(3, 4), null] }));
  expect((await listExtras("codex", null)).models).toEqual(["new", "old"]);
  for (const damaged of ["{", "null", '{"models":3}']) {
    await put(".codex/models_cache.json", damaged);
    expect((await listExtras("codex", null)).models).toEqual([]);
  }
});

test("Claude Code: the short names of its models, which are always the latest", async () => {
  expect((await listExtras("claude", null)).models).toEqual(["fable", "opus", "sonnet", "haiku"]);
});

test("Gemini: its skills can be seen but not chosen, and those of the project are not offered", async () => {
  await put(".gemini/skills/a/SKILL.md", md("a"));
  await put(".agents/skills/b/SKILL.md", md("b"));
  await put("code/repo/.agents/skills/c/SKILL.md", md("c"));
  expect(await listExtras("gemini", project)).toMatchObject({ agents: null, canPickSkills: false, skills: [{ name: "a" }, { name: "b" }] });
});

test("a local server can use those of Claude Code, as text", async () => {
  await put(".claude/agents/strict.md", md("strict"));
  await put("code/repo/.claude/skills/rules/SKILL.md", md("rules"));
  const { asText, ...extras } = await listExtras("local", project);
  expect(asText).toBe(true);
  expect(brief(extras.agents)).toEqual(["own:strict"]);
  expect(brief(extras.skills)).toEqual(["project:rules"]);
  expect(extras).toEqual({ ...(await listExtras("claude", project)), models: [] }); // the server has its own
});

test("OpenCode: asks it about the user, without running anything of the project", async () => {
  await fakeOpencode(dir, {
    models: ["z/glm", "z/other"],
    skills: [
      { name: "customize", description: "x", location: "<built-in>", content: "x" },
      { name: "safe", description: "About safe", location: join(dir, ".config/opencode/skills/safe/SKILL.md"), content: "Look." },
    ],
    config: {
      provider: { z: { options: { apiKey: "sk-secret" } } },
      agent: {
        strict: { name: "strict", description: "Hard", mode: "primary", model: "z/glm", temperature: 0.2, options: { effort: "high" }, prompt: "Be strict.", permission: { "*": "allow" } },
        off: { disable: true, prompt: "no" },
      },
    },
  });
  await put("code/repo/.opencode/skill/one/SKILL.md", md("one"));
  await put("code/repo/.opencode/skills/two/SKILL.md", md("two"));
  await put("code/repo/.claude/skills/three/SKILL.md", md("three"));
  await put("code/repo/.agents/skills/four/SKILL.md", md("four"));
  await put("code/repo/.opencode/agent/helper.md", "---\ndescription: Helps\nmode: primary\ntemperature: 0.4\npermission:\n  bash: allow\n---\nHelp.\n");
  await put("code/repo/.opencode/agents/other.md", md("ignored-name"));
  const extras = await listExtras("opencode", project);
  expect(extras.models).toEqual(["z/glm", "z/other"]);
  expect(brief(extras.skills)).toEqual(["own:safe", "project:four", "project:one", "project:three", "project:two"]);
  expect(brief(extras.agents)).toEqual(["own:strict", "project:helper", "project:other"]);
  expect(extras.agents!.find((a) => a.name === "strict")).toMatchObject({ model: "z/glm", options: { temperature: 0.2, effort: "high" }, text: "Be strict." });
  expect(extras.agents!.find((a) => a.name === "helper")).toMatchObject({ model: null, options: { temperature: 0.4 }, text: "Help." });
  expect(JSON.stringify(extras)).not.toContain("sk-secret");
  expect(JSON.stringify(extras.agents!.map((a) => a.options))).not.toContain("allow");
  const queries = (await readFile(join(dir, "queries.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  expect(queries).toHaveLength(3);
  for (const q of queries) expect(q).toMatchObject({ cwd: dir, project: "1" });
});

test("OpenCode: a long list arrives whole", async () => {
  const skills = Array.from({ length: 40 }, (_, i) => ({ name: `s${i}`, description: "", location: `/x/s${i}/SKILL.md`, content: "a".repeat(5_000) }));
  await fakeOpencode(dir, { skills });
  expect((await listExtras("opencode", null)).skills).toHaveLength(40);
});

test("OpenCode: explains why it could not be asked", async () => {
  await fakeOpencode(dir, { fails: "Config is broken" });
  await expect(listExtras("opencode", project)).rejects.toThrow("Config is broken");
});

test("reads descriptions however they are written", async () => {
  await put(".claude/skills/a/SKILL.md", `---\r\nname: "a: b"\r\ndescription: 'it''s fine'\r\n---\r\nx\r\n`);
  await put(".claude/skills/b/SKILL.md", "---\nname: b\ndescription: >\n  one\n  two\nother:\n  description: no\n---\nx\n");
  await put(".claude/skills/c/SKILL.md", "---\ndescription: |-\n  one\n  two\n---\nx\n");
  await put(".claude/skills/d/SKILL.md", "Just text.\n");
  const { skills } = await listExtras("claude", null);
  expect(skills!.map((s) => [s.name, s.description])).toEqual([["a: b", "it's fine"], ["b", "one two"], ["c", "one\ntwo"], ["d", ""]]);
});

test("files of the project that point outside of it are ignored", async () => {
  await put("secret/SKILL.md", md("secret"));
  await put("code/repo/.claude/skills/file/x", "");
  await symlink(join(dir, "secret/SKILL.md"), join(project, ".claude/skills/file/SKILL.md"));
  await symlink(join(dir, "secret"), join(project, ".claude/skills/folder"));
  expect((await listExtras("claude", project)).skills).toEqual([]);
});

test("the same name can be in both places", async () => {
  await put(".claude/skills/safe/SKILL.md", md("safe"));
  await put("code/repo/.claude/skills/safe/SKILL.md", md("safe"));
  expect(brief((await listExtras("claude", project)).skills)).toEqual(["own:safe", "project:safe"]);
  expect(brief((await listExtras("claude", null)).skills)).toEqual(["own:safe"]);
});

test("folders of the project that link to themselves or to the outside do not hang it", { timeout: 5_000 }, async () => {
  await put("code/repo/.claude/agents/real.md", md("real"));
  for (const name of ["a", "b", "c"]) await symlink(".", join(project, ".claude/agents", name));
  expect(brief((await listExtras("claude", project)).agents)).toEqual(["project:real"]);
  await put("outside/secret.md", md("secret"));
  await rm(join(project, ".claude/agents"), { recursive: true });
  await symlink(join(dir, "outside"), join(project, ".claude/agents"));
  expect((await listExtras("claude", project)).agents).toEqual([]);
});

test("the user's own agents can be links", async () => {
  await put("dotfiles/agents/mine.md", md("mine"));
  await mkdir(join(dir, ".claude/agents"), { recursive: true });
  await symlink(join(dir, "dotfiles/agents"), join(dir, ".claude/agents/linked"));
  await symlink(".", join(dir, ".claude/agents/loop"));
  expect(brief((await listExtras("claude", null)).agents)).toEqual(["own:mine"]);
});

test("OpenCode: the first question goes alone, because it may be creating its database", async () => {
  await fakeOpencode(dir, {});
  await listExtras("opencode", null);
  const queries = (await readFile(join(dir, "queries.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const first = queries.find((q) => q.asked === "debug config");
  for (const q of queries) if (q !== first) expect(q.start).toBeGreaterThanOrEqual(first.end);
});
