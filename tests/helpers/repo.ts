import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function runGit(cwd: string, ...args: string[]): Promise<string> {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_EDITOR: "true",
  };
  return (await run("git", args, { cwd, env })).stdout;
}

export async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "local-review-")));
}

export interface TestRepo {
  /** Main worktree. Its parent directory is private to the test, so siblings can live there. */
  dir: string;
  git(...args: string[]): Promise<string>;
  write(path: string, content: string | Buffer): Promise<void>;
  commit(message: string): Promise<void>;
  cleanup(): Promise<void>;
}

export async function makeRepo(): Promise<TestRepo> {
  const parent = await tempDir();
  const dir = join(parent, "repo");
  await mkdir(dir);
  await runGit(dir, "init", "-q", "-b", "main");
  return {
    dir,
    git: (...args) => runGit(dir, ...args),
    async write(path, content) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    },
    async commit(message) {
      await runGit(dir, "add", "-A");
      await runGit(dir, "commit", "-q", "--allow-empty", "-m", message);
    },
    // The server may still be saving when a page closes.
    cleanup: () => rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  };
}
