import { excerpt } from "./tools";

/** Tells what a reviewer is doing. A step with the same key as the last one takes its place. */
export type OnStep = (text: string, key?: string) => void;

type Fields = Record<string, unknown>;

/** Follows the events that a tool writes, one per line, while it works. */
export interface EventReader {
  read(event: Fields): void;
  /** Null until it gives it. */
  answer: string | null;
  error: string | null;
}

/** The events are of the tools, which can change them: what is not understood is ignored. */
export function eventReader(tool: "claude" | "codex", cwd: string, onStep: OnStep): EventReader {
  const relative = (path: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);
  const say = (text: unknown) => {
    if (typeof text !== "string" || !text.trim()) return;
    onStep(/^\W*(json\s*)?\{\s*"(summary|comments)"/.test(text) ? "Writing its comments" : text.trim());
  };
  const reader: EventReader = { read: tool === "claude" ? readClaude : readCodex, answer: null, error: null };
  return reader;

  function readClaude(event: Fields): void {
    if (event.type === "result" && typeof event.result === "string") {
      if (event.is_error) reader.error = event.result;
      else reader.answer = event.result;
    }
    const content = event.type === "assistant" && (event.message as Fields | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const part of content as (Fields | null)[]) {
      if (part?.type === "text") say(part.text);
      else if (part?.type === "thinking") say(part.thinking || "Thinking");
      else if (part?.type === "tool_use") onStep(describeUse(String(part.name), (part.input ?? {}) as Fields));
    }
  }

  function describeUse(name: string, input: Fields): string {
    const where = typeof input.path === "string" && input.path !== cwd ? ` in ${relative(input.path)}` : "";
    if (name === "Read") return `Reading ${relative(String(input.file_path))}`;
    if (name === "Grep") return `Searching for ${input.pattern}${where}`;
    if (name === "Glob") return `Looking for files ${input.pattern}${where}`;
    if (name === "Skill") return `Using the skill ${input.skill}`;
    return `Using ${name}`;
  }

  function readCodex(event: Fields): void {
    if (event.type === "error" && typeof event.message === "string") reader.error = event.message;
    if (event.type === "turn.failed") {
      reader.error = errorText(event.error) ?? reader.error ?? "It did not say why.";
      reader.answer = null; // what it said before is not the answer
    }
    const item = (event.item ?? {}) as Fields;
    if (event.type === "item.started" && item.type === "command_execution") onStep(`Running ${withoutShell(String(item.command))}`);
    if (event.type !== "item.completed" || typeof item.text !== "string") return;
    if (item.type === "agent_message") {
      reader.answer = item.text; // the last one is the answer
      say(item.text);
    } else if (item.type === "reasoning") say(item.text.replace(/\*\*/g, ""));
  }
}

/** Codex runs everything as /bin/zsh -lc '…'. */
const withoutShell = (command: string) => /^\S*sh -lc (['"]?)([\s\S]*)\1$/.exec(command)?.[2] ?? command;

/** The answer of a server that sends it in pieces, as `data: {…}` lines. */
export function pieceReader(onStep: OnStep) {
  let content = "";
  let thought = 0;
  return {
    get content() {
      return content;
    },
    /** Throws when the server says that it failed. */
    line(line: string): void {
      if (!line.startsWith("data:")) return;
      let piece: { error?: unknown; choices?: { delta?: Fields }[] } | null;
      try {
        piece = JSON.parse(line.slice(5)) as typeof piece;
      } catch {
        return; // [DONE]
      }
      if (piece?.error) throw new Error(errorText(piece.error) ?? "The local server failed.");
      const delta = piece?.choices?.[0]?.delta;
      const thinking = delta?.reasoning_content ?? delta?.reasoning;
      if (typeof thinking === "string" && thinking) onStep(`Thinking · ${(thought += thinking.length).toLocaleString("en")} characters`, "thinking");
      if (typeof delta?.content === "string" && delta.content) {
        content += delta.content;
        onStep(`Writing its comments · ${content.length.toLocaleString("en")} characters`, "writing");
      }
    },
  };
}

/** Servers send it as a text or inside an object. */
export function errorText(error: unknown): string | null {
  const text = typeof error === "string" ? error : (error as { message?: unknown } | null | undefined)?.message;
  return typeof text === "string" ? excerpt(text) : null;
}
