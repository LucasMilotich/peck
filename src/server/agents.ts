import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export interface Agent {
  id: string;
  name: string;
}

interface AgentTool extends Agent {
  /** Arguments to answer the prompt of the standard input and exit, allowed to read but not to edit or run things. */
  args: string[];
}

const TOOLS: AgentTool[] = [
  {
    id: "claude",
    name: "Claude Code",
    // Without the settings of the project: the branch under review could bring hooks of its own.
    args: ["-p", "--tools", "Read,Grep,Glob", "--setting-sources", "user", "--strict-mcp-config"],
  },
  { id: "codex", name: "Codex", args: ["exec", "--sandbox", "read-only", "-"] },
  { id: "gemini", name: "Gemini CLI", args: ["--approval-mode", "plan", "-p", "Do what the text above asks."] },
];

const TIMEOUT_MS = 15 * 60_000;
const MAX_OUTPUT = 5_000_000;

/** An app opened from the dock may not have in its PATH the folders where these tools are installed. */
export const folders = () => [
  ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
  join(homedir(), ".local/bin"), join(homedir(), ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin",
];

export async function locate(command: string): Promise<string | null> {
  for (const folder of folders()) {
    const path = join(folder, command);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  return null;
}

export async function installedAgents(): Promise<Agent[]> {
  const found = await Promise.all(TOOLS.map((t) => locate(t.id)));
  return TOOLS.filter((_, i) => found[i]).map(({ id, name }) => ({ id, name }));
}

/** Resolves with what the agent answers. */
export async function askAgent(id: string, prompt: string, cwd: string, signal: AbortSignal): Promise<string> {
  const tool = TOOLS.find((t) => t.id === id);
  const path = tool && (await locate(tool.id));
  if (!path) throw new Error("That tool is not installed.");
  signal.throwIfAborted();
  // Claude Code refuses to start inside another one, and it may be the one that opened this app.
  const { CLAUDECODE: _, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(path, tool.args, { cwd, env: { ...env, PATH: folders().join(delimiter) }, detached: true, stdio: "pipe" });
    let out = "";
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
    const timer = setTimeout(() => stop(`${tool.name} took more than ${TIMEOUT_MS / 60_000} minutes.`), TIMEOUT_MS);
    signal.addEventListener("abort", onAbort);
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      out += text;
      if (out.length > MAX_OUTPUT) stop(`${tool.name} answered too much.`);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => (err = (err + text).slice(-4_000)));
    child.stdin.on("error", () => {}); // it can exit without reading everything
    child.stdin.end(prompt);
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    child.once("error", (e) => {
      done();
      reject(new Error(`${tool.name} could not start: ${e.message}`));
    });
    child.once("close", (code) => {
      done();
      if (problem) reject(new Error(problem));
      else if (code !== 0) reject(new Error(`${tool.name} failed: ${excerpt(err.trim() || out.trim()) || `it ended with code ${code}`}`));
      else resolve(out);
    });
  });
}

/** The end of a text, where errors usually are. */
export const excerpt = (text: string) => (text.length > 600 ? `…${text.slice(-600)}` : text);
