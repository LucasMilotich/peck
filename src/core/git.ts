import { execFile } from "node:child_process";

/** Variables that would point git at another repo or change its output, e.g. when run from a hook. */
const STRIPPED = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_EXTERNAL_DIFF",
  "GIT_DIFF_OPTS",
];

export class GitError extends Error {
  constructor(
    args: string[],
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(stderr.trim() || `git ${args[0]} failed`);
    this.name = "GitError";
  }
}

export interface GitOptions {
  okCodes?: number[];
  /** For commands that run the user's hooks, which should see their usual settings. */
  runsHooks?: boolean;
}

export function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  if (!opts.runsHooks) Object.assign(env, { GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" });
  for (const name of STRIPPED) delete env[name];
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env, encoding: "buffer", maxBuffer: 512 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
      if (!error || (code !== null && opts.okCodes?.includes(code))) resolve(stdout);
      else reject(new GitError(args, code, stderr.toString() || error.message));
    });
  });
}

export async function gitText(cwd: string, args: string[], opts?: GitOptions): Promise<string> {
  return (await git(cwd, args, opts)).toString("utf8");
}
