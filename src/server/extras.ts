import { spawn } from "node:child_process";
import { mkdtemp, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join, sep } from "node:path";
import type { ToolId } from "../core/reviewers";
import { excerpt, folders, locate } from "./agents";

/** A skill or an agent that a reviewer can use. */
export interface Extra {
  name: string;
  description: string;
  origin: "own" | "project";
  text: string;
  path: string | null;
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
  /** Empty when the tool does not list them. */
  models: string[];
}

type Origin = Extra["origin"];

const MAX_FILE = 500_000;
const QUERY_TIMEOUT_MS = 20_000;
const MODEL_OPTIONS = ["temperature", "top_p", "variant", "steps", "maxSteps", "reasoningEffort"];

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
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
    case "claude":
      return {
        skills: [...(await own(join(claudeDir(), "skills"))), ...(await ofProject(".claude/skills"))],
        agents: [
          ...(await readAgents([join(claudeDir(), "agents")], "own", null)),
          ...(projectDir ? await readAgents([join(projectDir, ".claude/agents")], "project", projectDir) : []),
        ],
        canPickSkills: true,
        models: [],
      };
    case "codex":
      return {
        skills: [...(await own(join(codexDir(), "skills"), shared())), ...(await ofProject(".agents/skills", ".codex/skills"))],
        agents: null, canPickSkills: true, models: [],
      };
    case "gemini":
      return { skills: await own(join(homedir(), ".gemini/skills"), shared()), agents: null, canPickSkills: false, models: [] };
    case "opencode": {
      const [config, skills, models] = await Promise.all([askOpencode("debug", "config"), askOpencode("debug", "skill"), askOpencode("models")]);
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
      return { skills: null, agents: null, canPickSkills: false, models: [] };
  }
}

async function readSkills(dirs: string[], origin: Origin, inside: string | null): Promise<Extra[]> {
  const found: Extra[] = [];
  for (const dir of dirs) {
    for (const folder of await names(dir)) {
      const path = join(dir, folder, "SKILL.md");
      const text = await readInside(path, inside);
      if (text === null) continue;
      const { fields } = parse(text);
      found.push({ name: fields.name || folder, description: fields.description ?? "", origin, text, path });
    }
  }
  return found;
}

/** OpenCode names agents after their file. */
async function readAgents(dirs: string[], origin: Origin, inside: string | null, nameOfFile = false): Promise<AgentExtra[]> {
  const found: AgentExtra[] = [];
  for (const dir of dirs) {
    const files = (await readdir(dir, { recursive: true }).catch(() => [])).filter((f) => f.endsWith(".md")).sort();
    for (const file of files) {
      const path = join(dir, file);
      const text = await readInside(path, inside);
      if (text === null) continue;
      const { fields, body } = parse(text);
      const own = nameOfFile ? file.slice(0, -3).split(sep).join("/") : fields.name || basename(file, ".md");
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

/** Null if it cannot be read, or if it is not really inside `folder`. */
async function readInside(path: string, folder: string | null): Promise<string | null> {
  try {
    if (folder && !(await realpath(path)).startsWith((await realpath(folder)) + sep)) return null;
    const info = await stat(path);
    return info.isFile() && info.size <= MAX_FILE ? await readFile(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** The texts at the first level of the header of a Markdown file. Anything more elaborate in it is ignored. */
function parse(file: string): { fields: Record<string, string>; body: string } {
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

/** Away from the project, whose settings can bring code of their own. */
export const OPENCODE_ENV = { OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" };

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
