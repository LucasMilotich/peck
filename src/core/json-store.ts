import { randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const LOCK_TIMEOUT_MS = 5_000;

export class CorruptFileError extends Error {
  constructor(file: string) {
    super(`El archivo ${file} está dañado. No se modificó: revisalo o movelo a otro lugar para seguir.`);
    this.name = "CorruptFileError";
  }
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if (codeOf(e) === "ENOENT") return fallback;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CorruptFileError(file);
  }
}

/** Reads, changes and writes a file as one step, even if other processes do the same. */
export async function updateJson<T>(file: string, fallback: T, fn: (value: T) => T): Promise<T> {
  return withLock(file, async () => {
    const next = fn(await readJson(file, fallback));
    const temp = tempName(file);
    try {
      await writeSynced(temp, JSON.stringify(next, null, 2) + "\n");
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    return next;
  });
}

/** Runs `fn` while holding `<file>.lock`. */
export async function withLock<T>(file: string, fn: () => Promise<T>, timeoutMs = LOCK_TIMEOUT_MS): Promise<T> {
  let release: () => Promise<void>;
  try {
    await mkdir(dirname(file), { recursive: true });
    release = await acquire(`${file}.lock`, timeoutMs);
  } catch (e) {
    if (["EACCES", "EPERM", "EROFS"].includes(codeOf(e) ?? ""))
      throw new Error(`No hay permiso para escribir en ${dirname(file)}. Si esto corre en un sandbox, habilitá la escritura en esa carpeta.`);
    throw e;
  }
  try {
    return await fn();
  } finally {
    await release();
  }
}

const tempName = (file: string) => `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;

async function writeSynced(file: string, content: string): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function acquire(lock: string, timeoutMs: number): Promise<() => Promise<void>> {
  const deadline = Date.now() + timeoutMs;
  // Linking a file that already holds the pid means nobody ever sees an empty lock.
  const own = tempName(lock);
  await writeSynced(own, String(process.pid));
  try {
    for (;;) {
      try {
        await link(own, lock);
        return () => rm(lock, { force: true });
      } catch (e) {
        if (codeOf(e) !== "EEXIST") throw e;
      }
      if (await holderIsDead(lock)) await discardDeadLock(lock);
      else if (Date.now() > deadline)
        throw new Error(`Los datos están en uso por otro proceso. Si no hay ninguno, borrá ${lock}`);
      else await sleep(5 + Math.random() * 20);
    }
  } finally {
    await rm(own, { force: true });
  }
}

async function holderIsDead(lock: string): Promise<boolean> {
  const pid = Number(await readFile(lock, "utf8").catch(() => ""));
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return codeOf(e) === "ESRCH";
  }
}

/** Another process may have replaced the dead lock meanwhile: if we grabbed a live one, put it back. */
async function discardDeadLock(lock: string): Promise<void> {
  const taken = tempName(lock);
  try {
    await rename(lock, taken);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return;
    throw e;
  }
  if (!(await holderIsDead(taken))) await link(taken, lock).catch(() => {});
  await rm(taken, { force: true });
}
