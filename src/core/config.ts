import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { GitError } from "./git";
import { readJson, updateJson } from "./json-store";
import { findRepo, shortHash, type Repo } from "./worktrees";
import { DEFAULT_PREFS, type Prefs } from "./prefs";
import type { Reviewer } from "./reviewers";

export interface Project extends Repo {
  available: boolean;
  /** Branches to show even though they have no worktree. */
  branches: string[];
}

interface Config {
  projects: { commonDir: string; name: string; branches?: string[] }[];
  prefs: Partial<Prefs>;
  /** Missing until there is something to put in it. */
  reviewers?: Reviewer[];
}

const DEFAULTS: Config = { projects: [], prefs: {} };

export function configDir(): string {
  return process.env.LOCAL_REVIEW_HOME || join(homedir(), ".config", "local-review");
}

const configFile = () => join(configDir(), "config.json");
export const readConfig = () => readJson(configFile(), DEFAULTS);
export const updateConfig = (fn: (config: Config) => Config) => updateJson(configFile(), DEFAULTS, fn);
const isDirectory = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);

export async function listProjects(): Promise<Project[]> {
  const { projects } = await readConfig();
  return Promise.all(projects.map(async (p) => ({ id: shortHash(p.commonDir), ...p, branches: p.branches ?? [], available: await isDirectory(p.commonDir) })));
}

export const expandHome = (path: string) => path.trim().replace(/^~(?=\/|$)/, homedir());

export async function addProject(input: string): Promise<Repo> {
  const path = expandHome(input);
  if (!isAbsolute(path)) throw new Error("Enter the full path of the folder, for example ~/code/my-api.");
  if (!(await isDirectory(path))) throw new Error(`The folder ${path} does not exist.`);
  const repo = await findRepo(path).catch((e) => {
    throw e instanceof GitError && /not a git repository/.test(e.stderr) ? new Error(`${path} is not a git repo.`) : e;
  });
  await updateConfig((c) =>
    c.projects.some((p) => p.commonDir === repo.commonDir)
      ? c
      : { ...c, projects: [...c.projects, { commonDir: repo.commonDir, name: repo.name }] },
  );
  return repo;
}

export async function removeProject(id: string): Promise<void> {
  await updateConfig((c) => ({ ...c, projects: c.projects.filter((p) => shortHash(p.commonDir) !== id) }));
}

/** Shows or hides a branch that has no worktree. */
export async function setBranchShown(projectId: string, name: string, shown: boolean): Promise<void> {
  await updateConfig((c) => ({
    ...c,
    projects: c.projects.map((p) => {
      if (shortHash(p.commonDir) !== projectId) return p;
      const others = (p.branches ?? []).filter((b) => b !== name);
      return { ...p, branches: shown ? [...others, name] : others };
    }),
  }));
}

export async function getPrefs(): Promise<Prefs> {
  return { ...DEFAULT_PREFS, ...(await readConfig()).prefs };
}

export async function setPrefs(prefs: Partial<Prefs>): Promise<void> {
  await updateConfig((c) => ({ ...c, prefs: { ...c.prefs, ...prefs } }));
}

/** Shared secret between the CLI, the server and the browser. Created on first use. */
export async function getToken(): Promise<string> {
  const file = join(configDir(), "token.json");
  const saved = await readJson<{ token: string } | null>(file, null);
  if (saved) return saved.token;
  return (await updateJson(file, { token: "" }, (v) => (v.token ? v : { token: randomBytes(32).toString("hex") }))).token;
}
