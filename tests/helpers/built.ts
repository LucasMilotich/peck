import { execFile } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";

export interface Built {
  bin: string;
  run(args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv }): Promise<{ code: number; out: string; err: string }>;
}

/** Bundles the real CLI into `dir` and runs it with its own settings folder. */
export async function buildCli(dir: string): Promise<Built> {
  const bin = join(dir, "cli.js");
  await mkdir(join(dir, "ui"), { recursive: true });
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(join(dir, "ui/index.html"), "<h1>ui</h1>");
  await build({
    entryPoints: ["src/bin.ts"], bundle: true, platform: "node", format: "esm", outfile: bin, logLevel: "silent",
    banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
  });
  await build({ entryPoints: ["src/desktop/main.ts"], bundle: true, platform: "node", format: "cjs", external: ["electron"], outfile: join(dir, "desktop.cjs"), logLevel: "silent" });
  await chmod(bin, 0o755);
  return {
    bin,
    run: (args, { cwd = dir, env = {} } = {}) =>
      new Promise((resolve) => {
        execFile(process.execPath, [bin, ...args], { cwd, env: { ...process.env, LOCAL_REVIEW_HOME: join(dir, "home"), ...env } }, (e, out, err) =>
          resolve({ code: e ? Number(e.code) : 0, out, err }),
        );
      }),
  };
}

export const urlIn = (out: string) => new URL(out.match(/http:\S+/)![0]);
export const paramsOf = (url: URL) => new URLSearchParams(url.hash.slice(1));
