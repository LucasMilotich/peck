import { spawn } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import type { Reviewer } from "../core/reviewers";
import { MODEL_OPTIONS, parseHeader, type AgentExtra, type Extra, type Extras } from "./extras";
import { askLocal } from "./local-llm";
import { eventReader, type EventReader, type OnStep } from "./progress";
import { claudeDir, excerpt, folders, locate, MAX_OUTPUT, nameOf, OPENCODE_ENV, TIMEOUT_MS } from "./tools";

/** The agent and the skills of a review. */
export interface Setup {
  agent: AgentExtra | null;
  skills: Extra[];
  /** Chosen, but they are not here. */
  missing: string[];
}

export function resolveSetup(reviewer: Reviewer, extras: Extras, projectId: string): Setup {
  const missing: string[] = [];
  const project = reviewer.project[projectId] ?? { agent: null, skills: [] };
  const find = <T extends Extra>(list: T[] | null, origin: Extra["origin"], name: string | null): T | null => {
    if (name === null || !list) return null;
    const found = list.find((e) => e.origin === origin && e.name === name);
    if (!found) missing.push(name);
    return found ?? null;
  };
  const agent = find(extras.agents, "project", project.agent) ?? find(extras.agents, "own", reviewer.own.agent);
  const list = extras.canPickSkills ? extras.skills : null;
  const skills = [
    ...reviewer.own.skills.map((name) => find(list, "own", name)),
    ...project.skills.map((name) => find(list, "project", name)),
  ].filter((s) => s !== null);
  return { agent, skills, missing };
}

/** How to run a tool so that it answers the prompt of the standard input and exits. */
interface Command {
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** Goes before the prompt. */
  intro?: string;
  /** What to call the skills in the prompt. */
  skills?: string[];
  /** Its output is a list of events. */
  events?: "claude" | "codex";
}

interface Job {
  reviewer: Reviewer;
  setup: Setup;
  extras: Extras;
  cwd: string;
  /** Empty folder for this review only. */
  temp: string;
}

const AGENT = "peck-reviewer";

/**
 * All of them can read but not edit. Agents bring their instructions and their model: the permissions are always set here,
 * and what the project could use to start programs is left out, because it may be under review.
 */
const COMMANDS: Record<Exclude<Reviewer["tool"], "local">, (job: Job) => Promise<Command>> = {
  async claude({ reviewer, setup, extras, temp }) {
    const settings: Record<string, unknown> = { disableAllHooks: true, disableSkillShellExecution: true };
    const off = (extras.skills ?? []).filter((s) => s.origin === "own" && !s.plugin && !setup.skills.includes(s));
    if (off.length) settings.skillOverrides = turnedOff(off.flatMap((s) => [s.name, folderOf(s)]));
    const plugins = await enabledPlugins();
    if (plugins.length) settings.enabledPlugins = Object.fromEntries(plugins.map((p) => [p, false]));
    const args = ["-p", "--tools", `Read,Grep,Glob${setup.skills.length ? ",Skill" : ""}`, "--setting-sources", "user", "--strict-mcp-config", "--settings", JSON.stringify(settings)];
    if (reviewer.model) args.push("--model", reviewer.model);
    if (setup.agent) {
      const { description, text, model } = setup.agent;
      args.push("--agents", JSON.stringify({ [AGENT]: { description: description || AGENT, prompt: text, ...(model && { model }) } }), "--agent", AGENT);
    }
    const copied = new Map<Extra, string>();
    for (const s of setup.skills) {
      if (s.origin === "own" && !s.plugin) continue;
      const folder = s.plugin ? `${s.plugin}-${folderOf(s)}` : folderOf(s);
      let free = folder;
      for (let n = 2; [...copied.values()].includes(free); n++) free = `${folder}-${n}`;
      copied.set(s, free);
    }
    if (copied.size) {
      await mkdir(join(temp, ".claude-plugin"));
      await writeFile(join(temp, ".claude-plugin/plugin.json"), JSON.stringify({ name: "peck" }));
      for (const [s, folder] of copied) await copySkill(s, join(temp, "skills", folder));
      args.push("--plugin-dir", temp);
    }
    args.push("--output-format", "stream-json", "--verbose");
    return { args, events: "claude", skills: setup.skills.map((s) => (copied.has(s) ? `peck:${copied.get(s)}` : s.name)) };
  },

  async codex({ reviewer, setup, extras, cwd }) {
    // In a project that is not trusted it asks before each command, and nobody can answer: the sandbox is what keeps it from writing.
    const args = ["exec", "--json", "--sandbox", "read-only", "-c", `projects={${JSON.stringify(cwd)}={trust_level="untrusted"}}`, "-c", 'approval_policy="never"'];
    const off = [...(extras.skills ?? []).filter((s) => !setup.skills.includes(s)).map((s) => s.path!), ...(extras.unlisted ?? [])];
    const paths = new Set((await Promise.all(off.map(async (path) => [path, await realpath(path).catch(() => path)]))).flat());
    if (paths.size) args.push("-c", `skills.config=[${[...paths].map((p) => `{path=${JSON.stringify(p)},enabled=false}`).join(",")}]`);
    if (reviewer.model) args.push("--model", reviewer.model);
    return { args: [...args, "-"], events: "codex" };
  },

  async gemini({ reviewer, cwd, temp }) {
    const model = reviewer.model ? ["--model", reviewer.model] : [];
    return {
      args: ["--approval-mode", "plan", "--skip-trust", "--include-directories", cwd, ...model, "-p", "Do what the text above asks."],
      cwd: temp,
      intro: `The project is in ${cwd}`,
    };
  },

  async opencode({ reviewer, setup, extras, temp }) {
    const own = new Set(extras.skills?.filter((s) => s.origin === "own").map((s) => s.name));
    const skills: { name: string; folder: string }[] = [];
    for (const [i, s] of setup.skills.entries()) {
      if (s.origin === "own") {
        skills.push({ name: s.name, folder: dirname(s.path!) });
        continue;
      }
      const folder = join(temp, String(i), folderOf(s));
      await copySkill(s, folder);
      const name = own.has(s.name) ? `project-${s.name}` : s.name;
      // With the same name, OpenCode would use the one of the user.
      if (name !== s.name) await writeFile(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(s.description)}\n---\n${parseHeader(s.text).body}`);
      skills.push({ name, folder });
    }
    const allow = (names: string[]) => Object.fromEntries(names.map((n) => [n, "allow"]));
    const permission = {
      "*": "deny", grep: "allow", glob: "allow", list: "allow", // the last one that matches wins
      read: { "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
      skill: { "*": "deny", ...allow(skills.map((s) => s.name)) },
      external_directory: { "*": "deny", ...allow(skills.map((s) => `${s.folder}/*`)) },
    };
    const config = {
      agent: { [AGENT]: { mode: "primary", ...(setup.agent && opencodeAgent(setup.agent)), permission } },
      ...(skills.length && { skills: { paths: skills.map((s) => s.folder) } }),
    };
    return {
      args: ["run", "--agent", AGENT, ...(reviewer.model ? ["-m", reviewer.model] : [])],
      env: { ...OPENCODE_ENV, OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_CONFIG_CONTENT: literal(config) },
      skills: skills.map((s) => s.name),
    };
  },
};

/** OpenCode replaces {file:…} and {env:…} before reading its settings: in the text of an agent, that would leak files and variables. */
const literal = (config: unknown) => JSON.stringify(config).replace(/\{(?=(file|env):)/gi, "\\u007b");

const folderOf = (skill: Extra) => basename(dirname(skill.path!));
const turnedOff = (names: string[]) => Object.fromEntries(names.map((n) => [n, "off"]));

function opencodeAgent({ text, model, options }: AgentExtra): Record<string, unknown> {
  const entries = Object.entries(options);
  const provider = entries.filter(([k]) => !MODEL_OPTIONS.includes(k));
  return {
    ...(text && { prompt: text }), ...(model && { model }),
    ...Object.fromEntries(entries.filter(([k]) => MODEL_OPTIONS.includes(k))),
    ...(provider.length && { options: Object.fromEntries(provider) }),
  };
}

/** Links are left out: they could lead anywhere. */
async function copySkill(skill: Extra, to: string): Promise<void> {
  await cp(await realpath(dirname(skill.path!)), to, { recursive: true, filter: async (path) => !(await lstat(path)).isSymbolicLink() });
  await writeFile(join(to, "SKILL.md"), skill.text); // the text that was shown
}

async function enabledPlugins(): Promise<string[]> {
  try {
    return Object.keys((JSON.parse(await readFile(join(claudeDir(), "settings.json"), "utf8")) as { enabledPlugins?: object }).enabledPlugins ?? {});
  } catch {
    return []; // Claude Code itself complains if its settings are damaged
  }
}

/** For a model with no tools, which cannot look for them. Only the main file of each skill: it could not open the others. */
function withInstructions({ agent, skills }: Setup, prompt: string): string {
  const parts = [
    ...(agent ? [`<agent>\n${agent.text}\n</agent>`] : []),
    ...skills.map((s) => `<skill name=${JSON.stringify(s.name)}>\n${parseHeader(s.text).body.trim()}\n</skill>`),
  ];
  if (!parts.length) return prompt;
  return `Follow these instructions when you review. You have no tools: skip the steps that need them. If they ask for another format of answer, ignore it and use the JSON that is described after them.

${parts.join("\n\n")}

${prompt}`;
}

/** Resolves with what the reviewer answers. */
export async function askReviewer(reviewer: Reviewer, setup: Setup, extras: Extras, prompt: string, cwd: string, signal: AbortSignal, onStep: OnStep = () => {}): Promise<string> {
  if (reviewer.tool === "local") return askLocal(reviewer.url, reviewer.model, withInstructions(setup, prompt), signal, undefined, onStep);
  const name = nameOf(reviewer.tool);
  const path = await locate(reviewer.tool);
  if (!path) throw new Error(`${name} is not installed.`);
  const temp = await realpath(await mkdtemp(join(tmpdir(), "peck-")));
  try {
    const command = await COMMANDS[reviewer.tool]({ reviewer, setup, extras, cwd, temp });
    const names = command.skills ?? setup.skills.map((s) => s.name);
    const input = [command.intro, names.length && `Use these skills for this review: ${names.join(", ")}.`, prompt].filter(Boolean).join("\n\n");
    return await run(name, path, { cwd, ...command }, input, signal, command.events ? eventReader(command.events, cwd, onStep) : null);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function run(name: string, path: string, command: Command, input: string, signal: AbortSignal, reader: EventReader | null): Promise<string> {
  // Claude Code refuses to start inside another one, and it may be the one that opened this app.
  const { CLAUDECODE: _, ...env } = process.env;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stopped."));
    const child = spawn(path, command.args, {
      cwd: command.cwd, env: { ...env, ...command.env, PATH: folders().join(delimiter) }, detached: true, stdio: "pipe",
    });
    /** Without the events, which can bring whole files. */
    let out = "";
    let line = "";
    const readLine = (text: string) => {
      const event = parseEvent(text);
      if (event) reader!.read(event);
      else out += text;
    };
    let err = "";
    let problem: string | null = null;
    const stop = (reason: string) => {
      problem ??= reason;
      try {
        process.kill(-child.pid!, "SIGTERM"); // with the processes it started
      } catch {
        // it had already finished
      }
    };
    const onAbort = () => stop("Stopped.");
    const timer = setTimeout(() => stop(`${name} took more than ${TIMEOUT_MS / 60_000} minutes.`), TIMEOUT_MS);
    signal.addEventListener("abort", onAbort);
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      if (reader) {
        const lines = (line + text).split(/(?<=\n)/);
        line = lines.at(-1)!.endsWith("\n") ? "" : lines.pop()!;
        lines.forEach(readLine);
      } else out += text;
      if (out.length > MAX_OUTPUT) stop(`${name} answered too much.`);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => (err = (err + text).slice(-4_000)));
    child.stdin.on("error", () => {}); // it can exit without reading everything
    child.stdin.end(input);
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    child.once("error", (e) => {
      done();
      reject(new Error(`${name} could not start: ${e.message}`));
    });
    child.once("close", (code) => {
      done();
      if (line) readLine(line);
      const { answer = null, error = null } = reader ?? {};
      if (problem) reject(new Error(problem));
      else if (code !== 0 || (error !== null && answer === null)) reject(new Error(`${name} failed: ${excerpt(error?.trim() || err.trim() || out.trim()) || `it ended with code ${code}`}`));
      else resolve(answer ?? out);
    });
  });
}

/** Null when the line is something else. */
function parseEvent(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try {
    const event = JSON.parse(line) as Record<string, unknown>;
    return typeof event.type === "string" ? event : null;
  } catch {
    return null;
  }
}
