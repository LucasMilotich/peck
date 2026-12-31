import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { ToolId } from "../core/reviewers";

export interface Tool {
  id: ToolId;
  name: string;
}

/** Those that have to be installed. The command is called like its id. */
const COMMANDS: Tool[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "gemini", name: "Gemini CLI" },
  { id: "opencode", name: "OpenCode" },
];

export const TIMEOUT_MS = 15 * 60_000;
export const MAX_OUTPUT = 5_000_000;

export const nameOf = (id: ToolId) => COMMANDS.find((t) => t.id === id)?.name ?? "Local server";

export async function listTools(): Promise<(Tool & { installed: boolean })[]> {
  const tools = await Promise.all(COMMANDS.map(async (t) => ({ ...t, installed: (await locate(t.id)) !== null })));
  return [...tools, { id: "local", name: "Local server", installed: true }];
}

/** Where package managers leave them, for all the users. */
export const SYSTEM_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];

/** An app opened from the dock may not have in its PATH the folders where these tools are installed. */
export const folders = () => [
  ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
  ...[".local/bin", ".claude/local", ".opencode/bin"].map((d) => join(homedir(), d)), ...SYSTEM_FOLDERS,
];

export async function locate(command: string): Promise<string | null> {
  for (const folder of folders()) {
    const path = join(folder, command);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  return null;
}

/** The end of a text, where errors usually are. */
export const excerpt = (text: string) => (text.length > 600 ? `…${text.slice(-600)}` : text);

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

/** Away from the settings of the project, which can bring code of their own. */
export const OPENCODE_ENV = { OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" };
