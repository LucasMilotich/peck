import { spawn } from "node:child_process";
import { mkdtemp, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, sep } from "node:path";
import type { ToolId } from "../core/reviewers";
import { claudeDir, excerpt, folders, locate, OPENCODE_ENV } from "./tools";

/** A skill or an agent that a reviewer can use. */
export interface Extra {
  name: string;
  description: string;
  origin: "own" | "project";
  text: string;
  path: string | null;
  /** The plugin of the user that brings it, which is also in its name. */
  plugin?: string;
}

export interface AgentExtra extends Extra {
  model: string | null;
  /** How the model runs, as in temperature. Never its permissions. */
  options: Record<string, unknown>;
}

export interface Extras {
  /** Null when the tool does not let you choose one. */
  agents: AgentExtra[] | null;
  skills: Extra[] | null;
  canPickSkills: boolean;
  /** The tool has none of its own: the text of the ones chosen goes with the prompt. */
  asText?: boolean;
  /** Files of skills that the tool would use but are not in the list, so they are always turned off. */
  unlisted?: string[];
  /** Empty when the tool does not list them. */
  models: string[];
}

export const NO_EXTRAS: Extras = { agents: null, skills: null, canPickSkills: false, models: [] };

type Origin = Extra["origin"];

const MAX_FILE = 500_000;
const MAX_FOLDERS = 5_000;
const MAX_DEPTH = 8;
const QUERY_TIMEOUT_MS = 20_000;
export const MODEL_OPTIONS = ["temperature", "top_p", "variant", "steps", "maxSteps", "reasoningEffort"];

const codexDir = () => process.env.CODEX_HOME || join(homedir(), ".codex");
const shared = () => join(homedir(), ".agents/skills");

/**
 * What the tool has for the user and in the project, which is null when its files are not at hand.
 * The project may be under review: its files are read as text and no tool is started in it.
 */
export async function listExtras(tool: ToolId, projectDir: string | null): Promise<Extras> {
  const own = (...dirs: string[]) => readSkills(dirs, "own", null);
  const ofProject = (...dirs: string[]) => (projectDir ? readSkills(dirs.map((d) => join(projectDir, d)), "project", projectDir) : []);
  switch (tool) {
    case "claude": {
      const plugins = await claudePlugins();
      return {
        skills: [...(await own(join(claudeDir(), "skills"))), ...plugins.skills, ...(await ofProject(".claude/skills"))],
        agents: [
          ...(await readAgents([join(claudeDir(), "agents")], "own", null)),
          ...plugins.agents,
          ...(projectDir ? await readAgents([join(projectDir, ".claude/agents")], "project", projectDir) : []),
        ],
        canPickSkills: true,
        models: ["fable", "opus", "sonnet", "haiku"], // each one is the latest of its kind
      };
    }
    case "codex": {
      const own = await codexSkills([join(codexDir(), "skills"), shared()], "own", null);
      const project = projectDir ? await codexSkills([".agents/skills", ".codex/skills"].map((d) => join(projectDir, d)), "project", projectDir) : null;
      return {
        skills: [...own.listed, ...(project?.listed ?? [])],
        agents: null, canPickSkills: true, models: await codexModels(),
        unlisted: [...own.unlisted, ...(project?.unlisted ?? [])],
      };
    }
    case "gemini":
      return { skills: await own(join(homedir(), ".gemini/skills"), shared()), agents: null, canPickSkills: false, models: [] };
    case "opencode": {
      const config = await askOpencode("debug", "config"); // alone: the first time, it creates its database
      const [skills, models] = await Promise.all([askOpencode("debug", "skill"), askOpencode("models")]);
      return {
        skills: [
          ...opencodeSkills(skills),
          ...(await ofProject(".opencode/skill", ".opencode/skills", ".claude/skills", ".agents/skills")),
        ],
        agents: [
          ...opencodeAgents(config),
          ...(projectDir ? await readAgents([".opencode/agent", ".opencode/agents"].map((d) => join(projectDir, d)), "project", projectDir, true) : []),
        ],
        canPickSkills: true,
        models: models.split("\n").map((m) => m.trim()).filter((m) => /^[^\s/]+\/\S+$/.test(m)),
      };
    }
    case "local":
      return { ...(await listExtras("claude", projectDir)), models: [], asText: true };
  }
}

/** Those of the user's account, best first. Codex saves them each time it asks for them. */
async function codexModels(): Promise<string[]> {
  try {
    const { models } = JSON.parse(await readFile(join(codexDir(), "models_cache.json"), "utf8")) as { models: ({ slug?: unknown; visibility?: unknown; priority?: number } | null)[] };
    return models
      .filter((m) => m?.visibility === "list" && typeof m.slug === "string")
      .sort((a, b) => (a!.priority ?? 0) - (b!.priority ?? 0))
      .map((m) => m!.slug as string);
  } catch {
    return []; // it can be written by hand
  }
}

/** Those of the plugins that are installed, even if only for some project: they are read as text, and the plugin stays off. */
async function claudePlugins(): Promise<{ skills: Extra[]; agents: AgentExtra[] }> {
  const skills: Extra[] = [];
  const agents: AgentExtra[] = [];
  for (const [id, copies] of Object.entries(await installedPlugins())) {
    const valid = (Array.isArray(copies) ? copies : []).filter((c) => typeof c?.installPath === "string") as { scope?: string; installPath: string }[];
    const copy = valid.find((c) => c.scope === "user") ?? valid.at(-1);
    if (!copy) continue;
    const plugin = id.split("@")[0]!;
    const named = <T extends Extra>(e: T): T => ({ ...e, name: `${plugin}:${e.name}`, plugin });
    skills.push(...(await readSkills([join(copy.installPath, "skills")], "own", null)).map(named));
    agents.push(...(await readAgents([join(copy.installPath, "agents")], "own", null)).map(named));
  }
  return { skills, agents };
}

async function installedPlugins(): Promise<object> {
  try {
    const list = JSON.parse(await readFile(join(claudeDir(), "plugins/installed_plugins.json"), "utf8")) as { plugins?: object } | null;
    return list?.plugins ?? {};
  } catch {
    return {}; // there are none, or Claude Code itself complains
  }
}

async function readSkills(dirs: string[], origin: Origin, inside: string | null): Promise<Extra[]> {
  const found: Extra[] = [];
  for (const dir of dirs) {
    for (const folder of await names(dir)) {
      const skill = await readSkill(join(dir, folder, "SKILL.md"), origin, inside);
      if (skill) found.push(skill);
    }
  }
  return found;
}

async function readSkill(path: string, origin: Origin, inside: string | null): Promise<Extra | null> {
  const text = await readInside(path, inside);
  if (text === null) return null;
  const { fields } = parseHeader(text);
  return { name: fields.name || basename(dirname(path)), description: fields.description ?? "", origin, text, path };
}

/** Codex looks for skills at any depth and follows links: what it would find and cannot be shown has to be known too. */
async function codexSkills(dirs: string[], origin: Origin, inside: string | null): Promise<{ listed: Extra[]; unlisted: string[] }> {
  const listed: Extra[] = [];
  const unlisted: string[] = [];
  for (const dir of dirs) {
    for (const path of await findFiles(dir, (name) => name === "SKILL.md", true)) {
      const hidden = path.slice(dir.length).split(sep).some((part) => part.startsWith("."));
      const skill = hidden ? null : await readSkill(path, origin, inside);
      if (skill) listed.push(skill);
      else unlisted.push(path);
    }
  }
  return { listed, unlisted };
}

/** At any depth. Each folder is visited once, even if links lead to it again, and there is a limit: the project may be hostile. */
async function findFiles(root: string, wanted: (name: string) => boolean, followLinks: boolean): Promise<string[]> {
  const found: string[] = [];
  const visited = new Set<string>();
  const pending = [{ dir: root, depth: 0 }];
  for (let next = pending.shift(); next && visited.size < MAX_FOLDERS; next = pending.shift()) {
    const { dir, depth } = next;
    const real = await realpath(dir).catch(() => null);
    if (real === null || visited.has(real)) continue;
    visited.add(real);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (wanted(entry.name)) found.push(path);
      else if (depth < MAX_DEPTH && (entry.isDirectory() || (followLinks && entry.isSymbolicLink()))) pending.push({ dir: path, depth: depth + 1 });
    }
  }
  return found;
}

/** OpenCode names agents after their file. */
async function readAgents(dirs: string[], origin: Origin, inside: string | null, nameOfFile = false): Promise<AgentExtra[]> {
  const found: AgentExtra[] = [];
  for (const dir of dirs) {
    if (inside && !(await isInside(dir, inside))) continue;
    for (const path of await findFiles(dir, (name) => name.endsWith(".md"), inside === null)) {
      const text = await readInside(path, inside);
      if (text === null) continue;
      const { fields, body } = parseHeader(text);
      const own = nameOfFile ? path.slice(dir.length + 1, -3).split(sep).join("/") : fields.name || basename(path, ".md");
      found.push({
        name: own, description: fields.description ?? "", origin, text: body.trim(), path,
        model: fields.model && fields.model !== "inherit" ? fields.model : null,
        options: Object.fromEntries(MODEL_OPTIONS.filter((k) => fields[k]).map((k) => [k, Number.isNaN(Number(fields[k])) ? fields[k] : Number(fields[k])])),
      });
    }
  }
  return found;
}

const names = async (dir: string) => (await readdir(dir).catch(() => [])).filter((n) => !n.startsWith(".")).sort();

const isInside = (path: string, folder: string) =>
  Promise.all([realpath(path), realpath(folder)]).then(([p, f]) => p.startsWith(f + sep), () => false);

/** Null if it cannot be read, or if it is not really inside `folder`. */
async function readInside(path: string, folder: string | null): Promise<string | null> {
  try {
    if (folder && !(await isInside(path, folder))) return null;
    const info = await stat(path);
    return info.isFile() && info.size <= MAX_FILE ? await readFile(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** The texts at the first level of the header of a Markdown file. Anything more elaborate in it is ignored. */
export function parseHeader(file: string): { fields: Record<string, string>; body: string } {
  const text = file.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const header = /^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/.exec(text);
  if (!header) return { fields: {}, body: text };
  const fields: Record<string, string> = Object.create(null);
  const lines = header[1]!.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const field = /^([\w-]+):[ \t]*(.*)$/.exec(lines[i]!);
    if (!field) continue;
    let value = field[2]!.trim();
    const more: string[] = [];
    while (i + 1 < lines.length && /^([ \t]|$)/.test(lines[i + 1]!)) more.push(lines[++i]!.trim());
    if (/^[|>][+-]?$/.test(value)) value = more.join(value[0] === "|" ? "\n" : " ").trim();
    else if (value.length > 1 && value[0] === '"' && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(["\\])/g, "$1");
    else if (value.length > 1 && value[0] === "'" && value.endsWith("'")) value = value.slice(1, -1).replaceAll("''", "'");
    fields[field[1]!] = value;
  }
  return { fields, body: text.slice(header[0].length) };
}

function opencodeSkills(output: string): Extra[] {
  const list = JSON.parse(output) as { name: string; description?: string; location: string; content: string }[];
  return list
    .filter((s) => !s.location.startsWith("<"))
    .map((s) => ({ name: s.name, description: s.description ?? "", origin: "own", text: s.content, path: s.location }));
}

/** The rest of the settings may have passwords: only the agents are used. */
function opencodeAgents(output: string): AgentExtra[] {
  type Raw = { description?: string; prompt?: string; model?: string; disable?: boolean; options?: Record<string, unknown> } & Record<string, unknown>;
  const { agent = {} } = JSON.parse(output) as { agent?: Record<string, Raw> };
  return Object.entries(agent)
    .filter(([, a]) => !a.disable)
    .map(([name, a]) => ({
      name, description: a.description ?? "", origin: "own", text: a.prompt ?? "", path: null, model: a.model ?? null,
      options: { ...a.options, ...Object.fromEntries(MODEL_OPTIONS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]])) },
    }));
}

/** It answers through a file: when it writes to a pipe, OpenCode exits before everything is out. */
async function askOpencode(...args: string[]): Promise<string> {
  const path = await locate("opencode");
  if (!path) throw new Error("OpenCode is not installed.");
  const dir = await mkdtemp(join(tmpdir(), "peck-"));
  try {
    const out = await open(join(dir, "out"), "w");
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(path, args, {
          cwd: homedir(), env: { ...process.env, ...OPENCODE_ENV, PATH: folders().join(delimiter) },
          stdio: ["ignore", out.fd, "pipe"], timeout: QUERY_TIMEOUT_MS,
        });
        let err = "";
        child.stderr!.setEncoding("utf8").on("data", (text: string) => (err = (err + text).slice(-4_000)));
        child.once("error", (e) => reject(new Error(`OpenCode could not start: ${e.message}`)));
        child.once("close", (code, signal) => {
          if (code === 0) resolve();
          else reject(new Error(signal ? "OpenCode took too long to answer." : `OpenCode failed: ${excerpt(err.trim()) || `it ended with code ${code}`}`));
        });
      });
    } finally {
      await out.close();
    }
    return await readFile(join(dir, "out"), "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
