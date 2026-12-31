import { spawn } from "node:child_process";
import { delimiter } from "node:path";
import type { ToolId } from "../core/reviewers";
import { excerpt, folders, locate, nameOf } from "./tools";

/** Their own commands to sign in: they open the browser and wait for the user. Peck never sees the password nor the session. */
const COMMANDS: Partial<Record<ToolId, string[]>> = { claude: ["auth", "login"], codex: ["login"] };
const TIMEOUT_MS = 10 * 60_000;
const NO_SESSION = /not logged in|failed to authenticate|run \/login|oauth session|authentication_error|401 unauthorized/i;

const running = new Map<ToolId, { done: Promise<void>; stop(reason: string): void }>();

/** If a review failed because the user has to sign in again, and it can be done from here. */
export const needsLogin = (tool: ToolId, error: string) => tool in COMMANDS && NO_SESSION.test(error);

/** Resolves when the user has signed in. While one is waiting, asking again joins it. */
export async function login(tool: ToolId): Promise<void> {
  const args = COMMANDS[tool];
  if (!args) throw new Error(`Sign in to ${nameOf(tool)} from a terminal.`);
  const path = await locate(tool);
  if (!path) throw new Error(`${nameOf(tool)} is not installed.`);
  let current = running.get(tool);
  if (!current) {
    current = start(nameOf(tool), path, args);
    running.set(tool, current);
    const forget = () => void running.delete(tool);
    current.done.then(forget, forget);
  }
  return current.done;
}

export const cancelLogin = (tool: ToolId) => running.get(tool)?.stop("Sign in cancelled.");

export function cancelLogins(): void {
  for (const tool of running.keys()) cancelLogin(tool);
}

function start(name: string, path: string, args: string[]) {
  const { CLAUDECODE: _, ...env } = process.env;
  const child = spawn(path, args, { env: { ...env, PATH: folders().join(delimiter) }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let problem: string | null = null;
  const stop = (reason: string) => {
    problem ??= reason;
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {
      // it had already finished
    }
  };
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => stop("Nobody signed in, so we stopped waiting."), TIMEOUT_MS);
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output = (output + text).slice(-4_000)));
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`${name} could not start: ${e.message}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (problem) reject(new Error(problem));
      else if (code !== 0) reject(new Error(`Could not sign in to ${name}. ${excerpt(output.trim())}`));
      else resolve();
    });
  });
  return { done, stop };
}
