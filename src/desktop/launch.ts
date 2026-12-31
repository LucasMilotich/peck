import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configDir } from "../core/config";
import { readJson, updateJson } from "../core/json-store";

export const APP_NAME = "Peck";
export const macApp = () => join(homedir(), "Applications", `${APP_NAME}.app`);

/** An app opened from the dock does not get what the terminal has, such as the PATH where git is. */
const TERMINAL_VARS = ["PATH", "TERM_PROGRAM", "TERMINAL"];
const envFile = () => join(configDir(), "terminal-env.json");

export async function rememberTerminal(): Promise<void> {
  const env = Object.fromEntries(TERMINAL_VARS.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  await updateJson<NodeJS.ProcessEnv>(envFile(), {}, () => env);
}
export const recallTerminal = () => readJson<NodeJS.ProcessEnv>(envFile(), {}).catch(() => ({}) as NodeJS.ProcessEnv);

const SHELL_MS = 5_000;

/** The PATH of a new terminal, for those who never ran the command in one. Null if the shell does not say it. */
export function askShellForPath(shell = process.env.SHELL || "/bin/zsh"): Promise<string | null> {
  const mark = "__PECK_PATH__"; // the settings of the user can print other things
  return new Promise((resolve) => {
    const child = execFile(shell, ["-ilc", `printf '%s' ${mark} "$PATH" ${mark}`], { timeout: SHELL_MS }, (_error, out) => resolve(out.split(mark)[1] || null));
    child.stdin?.end();
  });
}

/** True in the app that has everything inside: the commands of the package run in Node. */
export const isStandalone = () => process.versions.electron !== undefined;

/** Path of the Electron program. The first time, this downloads it. */
export const electronPath = () => createRequire(import.meta.url)("electron") as unknown as string;

/** Opens the window, or brings it to the front, on the project of a folder. False if it could not start. */
export async function openWindow(cwd: string, entry: string): Promise<boolean> {
  let command = isStandalone() ? process.execPath : join(macApp(), "Contents/MacOS/Electron");
  let args: string[] = [];
  const installed = isStandalone() || process.platform === "darwin" && (await access(command).then(() => true, () => false));
  if (!installed) {
    try {
      command = electronPath();
    } catch {
      return false;
    }
    args = [join(dirname(entry), "desktop.cjs")];
  }
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const opened = await new Promise<boolean>((resolve) => {
    child.once("message", () => resolve(true));
    child.once("exit", (code) => resolve(code === 0)); // it was already open
    child.once("error", () => resolve(false));
  });
  if (child.connected) child.disconnect();
  child.unref();
  return opened;
}
