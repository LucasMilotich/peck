import { spawn } from "node:child_process";
import { mkdir, open, realpath, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configDir, getToken } from "../core/config";
import { readJson, updateJson, withLock } from "../core/json-store";
import { createServer } from "./http";

const PORT = 7357;
const START_TIMEOUT_MS = 10_000;

interface Running {
  port: number;
  pid: number;
}

const stateFile = () => join(configDir(), "server.json");
const logFile = () => join(configDir(), "server.log");
export const entryPoint = () => realpath(process.argv[1]!);

/** Changes whenever the installed app does, even if its version number does not. */
const buildId = async () => String((await stat(await entryPoint())).mtimeMs);

/**
 * Asks the recorded server who it is. Null unless it is ours: it must accept our token.
 * A server that is alive but slow is still ours: starting another one would orphan it.
 */
async function findRunning(): Promise<(Running & { version: string }) | null> {
  const state = await readJson<Running | null>(stateFile(), null).catch(() => null);
  if (!state || !isAlive(state.pid)) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${state.port}/api/health`, {
      headers: { "x-review-token": await getToken() },
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const { version, pid } = (await res.json()) as { version: string; pid: number };
    return { port: state.port, pid, version };
  } catch (e) {
    if ((e as Error).name !== "TimeoutError") return null;
    throw new Error(`The app is open (process ${state.pid}) but not responding. Try again in a while or end that process.`);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const exclusively = <T>(fn: () => Promise<T>) => withLock(join(configDir(), "server-start"), fn, 2 * START_TIMEOUT_MS);

export function ensureServer(): Promise<{ port: number }> {
  return exclusively(async () => {
    const running = await findRunning();
    if (running?.version === (await buildId())) return { port: running.port };
    if (running) await kill(running.pid);
    return { port: await start() };
  });
}

/** Returns false when there was nothing to stop. */
export function stopServer(): Promise<boolean> {
  return exclusively(async () => {
    const running = await findRunning();
    if (running) await kill(running.pid);
    await rm(stateFile(), { force: true });
    return running !== null;
  });
}

/** Waits until it stops answering, not for the pid: a dead process can keep its pid for a while. */
async function kill(pid: number): Promise<void> {
  process.kill(pid);
  for (let i = 0; i < 200; i++) {
    if (!(await findRunning())) return;
    await sleep(25);
  }
  throw new Error(`The previous server (process ${pid}) did not stop.`);
}

async function start(): Promise<number> {
  await mkdir(configDir(), { recursive: true });
  await getToken();
  const log = await open(logFile(), "w", 0o600);
  try {
    const child = spawn(process.execPath, [await entryPoint(), "__serve"], {
      cwd: configDir(),
      detached: true,
      stdio: ["ignore", log.fd, log.fd, "ipc"],
    });
    const port = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error(`The app could not start. See the details in ${logFile()}`));
      const timer = setTimeout(() => {
        child.kill();
        fail();
      }, START_TIMEOUT_MS);
      child.once("message", (message) => {
        clearTimeout(timer);
        resolve((message as { port: number }).port);
      });
      child.once("error", fail);
      child.once("exit", fail);
    });
    child.disconnect();
    child.unref();
    await updateJson<Running | null>(stateFile(), null, () => ({ port, pid: child.pid! })).catch(async (e) => {
      child.kill();
      throw e;
    });
    return port;
  } finally {
    await log.close();
  }
}

/** Runs the server in this process. Started by `start` in the background. */
export async function serve(): Promise<void> {
  delete process.env.ELECTRON_RUN_AS_NODE; // only for this process, not for the git and terminals it starts
  const entry = await entryPoint();
  const server = createServer({ token: await getToken(), uiDir: join(dirname(entry), "ui"), version: await buildId() });
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  await listen(PORT).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EADDRINUSE") throw e;
    return listen(0);
  });
  process.once("SIGTERM", () => {
    server.close(() => process.exit(0)); // also stops the AI reviews
    server.closeAllConnections();
  });
  process.send?.({ port: (server.address() as AddressInfo).port });
}

export function openBrowser(url: string): void {
  const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" });
  child.on("error", () => {}); // no browser here: the printed URL is enough
  child.unref();
}
