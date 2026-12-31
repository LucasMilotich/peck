import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { SYSTEM_FOLDERS } from "../server/tools";
import { APP_NAME } from "./launch";

const run = promisify(execFile);
const NAMES = ["peck", "review"];
const MARK = "# Added by the Peck app";
/** It is in the PATH of every Mac, but only an administrator can write in it. */
const SHARED = "/usr/local/bin";

const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;
const scriptOf = (program: string, cli: string) => `#!/bin/sh
${MARK}
app=${quote(program)}
if [ ! -x "$app" ]; then
  echo "${APP_NAME} is not where it was. Open it, and install the command again from its menu." >&2
  exit 1
fi
ELECTRON_RUN_AS_NODE=1 exec "$app" ${quote(cli)} "$@"
`;

/** Lets the terminal, and the LLMs in it, use the app. Returns the commands that were added. `path` is the PATH of the terminal. */
export async function installCommand(program: string, cli: string, { path, folders = SYSTEM_FOLDERS }: { path: string; folders?: string[] }): Promise<string[]> {
  const reachable = path.split(delimiter);
  let folder: string | null = null;
  for (const f of folders) if (!folder && reachable.includes(f) && (await access(f, constants.W_OK).then(() => true, () => false))) folder = f;
  const targets: string[] = [];
  for (const name of NAMES) if (await isFree(join(folder ?? SHARED, name))) targets.push(join(folder ?? SHARED, name));
  if (targets.length === 0) throw new Error(`There are already commands called ${NAMES.join(" and ")} in ${folder ?? SHARED}. They were left as they are.`);

  const script = scriptOf(program, cli);
  if (folder) {
    for (const target of targets) {
      await writeFile(target, script);
      await chmod(target, 0o755);
    }
  } else await writeAsAdministrator(script, targets);
  return targets;
}

/** Or ours, from before. */
async function isFree(target: string): Promise<boolean> {
  const found = await lstat(target).catch(() => null);
  return !found || (found.isFile() && (await readFile(target, "utf8").catch(() => "")).includes(MARK));
}

async function writeAsAdministrator(script: string, targets: string[]): Promise<void> {
  const draft = await mkdtemp(join(tmpdir(), "peck-"));
  try {
    const file = join(draft, "command");
    await writeFile(file, script);
    const steps = [`mkdir -p ${SHARED}`, ...targets.map((t) => `install -m 755 ${quote(file)} ${quote(t)}`)].join(" && ");
    await run("osascript", ["-e", "on run argv", "-e", "do shell script (item 1 of argv) with administrator privileges", "-e", "end run", steps]);
  } catch (e) {
    if (/-128/.test((e as Error).message)) throw new Error("It was cancelled, so nothing was added.");
    throw e;
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
}
