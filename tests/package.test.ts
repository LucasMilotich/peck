import { execFile } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { paramsOf, urlIn } from "./helpers/built";
import { makeRepo, tempDir } from "./helpers/repo";

const run = promisify(execFile);

test("the packed app works once installed", async () => {
  const dir = await tempDir();
  const repo = await makeRepo();
  await repo.write("a.ts", "const a = 1;\n");
  await repo.commit("first");
  await repo.git("worktree", "add", "-q", "-b", "feat", "../linked");
  await run("npm", ["pack", "--pack-destination", dir]);
  const [tarball] = (await readdir(dir)).filter((f) => f.endsWith(".tgz"));
  const { stdout: listing } = await run("tar", ["-tzf", join(dir, tarball!)]);
  expect(listing).not.toMatch(/package\/(src|tests|docs)\//);
  await run("npm", ["install", "--global", "--prefix", join(dir, "prefix"), "--prefer-offline", "--no-audit", "--no-fund", join(dir, tarball!)]);

  const env = { ...process.env, LOCAL_REVIEW_HOME: join(dir, "home") };
  const review = (...args: string[]) => run(join(dir, "prefix/bin/review"), args, { cwd: join(repo.dir, "../linked"), env });
  try {
    const url = urlIn((await review("--no-open")).stdout);
    const html = await (await fetch(url)).text();
    const script = html.match(/src="([^"]+\.js)"/)![1]!;
    expect((await fetch(new URL(script, url))).status).toBe(200);
    const wt = `/api/wt/${paramsOf(url).get("wt")}`;
    const res = await fetch(new URL(wt, url), { headers: { "x-review-token": paramsOf(url).get("token")! } });
    expect(await res.json()).toMatchObject({ worktree: { branch: "feat" }, files: [] });
    expect((await run(join(dir, "prefix/bin/peck"), ["--help"], { env })).stdout).toContain("Peck");
    expect((await review("comments")).stdout).toBe("No open comments.\n");
  } finally {
    expect((await review("stop")).stdout).toContain("stopped");
    await repo.cleanup();
    await rm(dir, { recursive: true });
  }
}, 120_000);
