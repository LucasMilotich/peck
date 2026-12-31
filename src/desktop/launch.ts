import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configDir } from "../core/config";
import { readJson, updateJson } from "../core/json-store";

export const APP_NAME = "Local Review";
export const macApp = () => join(homedir(), "Applications", `${APP_NAME}.app`);

/** An app opened from the dock does not get what the terminal has, such as the PATH where git is. */
const TERMINAL_VARS = ["PATH", "TERM_PROGRAM", "TERMINAL"];
const envFile = () => join(configDir(), "terminal-env.json");

export async function rememberTerminal(): Promise<void> {
  const env = Object.fromEntries(TERMINAL_VARS.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  await updateJson<NodeJS.ProcessEnv>(envFile(), {}, () => env);
}
export const recallTerminal = () => readJson<NodeJS.ProcessEnv>(envFile(), {}).catch(() => ({}) as NodeJS.ProcessEnv);

/** Path of the Electron program. The first time, this downloads it. */
export const electronPath = () => createRequire(import.meta.url)("electron") as unknown as string;

/** Opens the window, or brings it to the front, on the project of a folder. False if it could not start. */
export async function openWindow(cwd: string, entry: string): Promise<boolean> {
  let command = join(macApp(), "Contents/MacOS/Electron");
  let args: string[] = [];
  const installed = process.platform === "darwin" && (await access(command).then(() => true, () => false));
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
