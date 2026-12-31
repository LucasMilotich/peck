import { randomBytes } from "node:crypto";
import { readConfig, updateConfig } from "./config";
import { NotFoundError } from "./reviews";

export const TOOL_IDS = ["claude", "codex", "gemini", "opencode", "local"] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export interface Choice {
  agent: string | null;
  skills: string[];
}

/** An AI that can review changes: a tool with a model, an agent and skills. */
export interface Reviewer {
  id: string;
  name: string;
  tool: ToolId;
  /** Empty: the one the tool uses by default. */
  model: string;
  /** Only for a local server. */
  url: string;
  selected: boolean;
  /** Agent and skills of the user, for every project. */
  own: Choice;
  /** Those that come with each project, by its id. An agent here wins over the user's. */
  project: Record<string, Choice>;
}

export type ReviewerInput = Omit<Reviewer, "id">;

const newId = () => randomBytes(4).toString("hex");
const NONE: Choice = { agent: null, skills: [] };

/** The first time, there is one for each installed tool. */
export async function listReviewers(installed: { id: ToolId; name: string }[]): Promise<Reviewer[]> {
  const { reviewers } = await readConfig();
  if (reviewers || installed.length === 0) return reviewers ?? [];
  const initial = installed.map(({ id, name }, i): Reviewer => ({
    id: newId(), name, tool: id, model: "", url: "", selected: i === 0, own: NONE, project: {},
  }));
  return (await updateConfig((c) => ({ ...c, reviewers: c.reviewers ?? initial }))).reviewers!;
}

export async function addReviewer(input: ReviewerInput): Promise<Reviewer> {
  const added = { id: newId(), ...checked(input) };
  await updateConfig((c) => {
    const others = c.reviewers ?? [];
    checkName(added, others);
    return { ...c, reviewers: [...others, added] };
  });
  return added;
}

export async function updateReviewer(id: string, change: Partial<ReviewerInput>): Promise<Reviewer> {
  let changed: Reviewer | undefined;
  await updateConfig((c) => {
    const all = c.reviewers ?? [];
    const old = all.find((r) => r.id === id);
    if (!old) throw new NotFoundError("That reviewer no longer exists.");
    // Agents and skills belong to the tool.
    const kept = change.tool === undefined || change.tool === old.tool ? old : { ...old, own: NONE, project: {} };
    const next = { id, ...checked({ ...kept, ...change, project: { ...kept.project, ...change.project } }) };
    checkName(next, all);
    changed = next;
    return { ...c, reviewers: all.map((r) => (r === old ? next : r)) };
  });
  return changed!;
}

export async function removeReviewer(id: string): Promise<void> {
  await updateConfig((c) => ({ ...c, reviewers: (c.reviewers ?? []).filter((r) => r.id !== id) }));
}

/** Comments are signed with the name. */
function checkName({ id, name }: Reviewer, all: Reviewer[]): void {
  if (all.some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a reviewer called ${name}.`);
}

/** It comes from the browser: nothing in it can be taken for granted. */
function checked(input: ReviewerInput): ReviewerInput {
  const name = text(input.name, "name");
  if (!name) throw new Error("Give the reviewer a name.");
  if (!TOOL_IDS.includes(input.tool)) throw new Error("Choose a tool.");
  const model = text(input.model, "model");
  if (model.startsWith("-")) throw new Error("That is not the name of a model.");
  const local = input.tool === "local";
  if (local && !model) throw new Error("Enter the name of the model.");
  if (!input.project || typeof input.project !== "object") throw new Error('"project" is not valid.');
  return {
    name, tool: input.tool, model, selected: input.selected === true,
    url: local ? checkedUrl(text(input.url, "url")) : "",
    own: checkedChoice(input.own),
    project: Object.fromEntries(Object.entries(input.project).map(([id, choice]) => [id, checkedChoice(choice)])),
  };
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length > 500) throw new Error(`"${field}" is not valid.`);
  return value.trim();
}

export function checkedUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) throw new Error("Enter the address of the server, for example http://localhost:11434.");
  if (url.username || url.password) throw new Error("The address cannot include a password.");
  return value;
}

function checkedChoice(value: unknown): Choice {
  const { agent, skills } = (value ?? {}) as Partial<Choice>;
  if (!(agent === null || typeof agent === "string") || !Array.isArray(skills) || !skills.every((s) => typeof s === "string"))
    throw new Error("The agent or the skills are not valid.");
  return { agent, skills: [...new Set(skills)] };
}
