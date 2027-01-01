import { expect, test } from "vitest";
import { eventReader } from "../src/server/progress";

function read(tool: "claude" | "codex", events: unknown[]) {
  const steps: string[] = [];
  const reader = eventReader(tool, "/code/repo", (text) => steps.push(text));
  for (const e of events) reader.read(e as Record<string, unknown>);
  return { steps, answer: reader.answer, error: reader.error };
}
const claude = (...content: unknown[]) => ({ type: "assistant", message: { content } });
const use = (name: string, input: unknown) => claude({ type: "tool_use", name, input });
const item = (fields: object, type = "item.completed") => ({ type, item: fields });

test("Claude Code: what it reads, looks for and says, and its answer", () => {
  expect(read("claude", [
    { type: "system", subtype: "init" },
    claude({ type: "thinking", thinking: "" }, { type: "text", text: "Let me look.\n" }),
    use("Read", { file_path: "/code/repo/src/a.ts" }),
    use("Grep", { pattern: "load\\(", path: "/code/repo/src" }),
    use("Glob", { pattern: "**/*.ts" }),
    use("Skill", { skill: "tdd" }),
    use("Other", {}),
    { type: "user", message: { content: [{ type: "tool_result", content: "secret" }] } },
    claude({ type: "text", text: '{"summary":"x","comments":[]}' }),
    { type: "result", is_error: false, result: '{"summary":"x","comments":[]}' },
  ])).toEqual({
    steps: ["Thinking", "Let me look.", "Reading src/a.ts", "Searching for load\\( in src", "Looking for files **/*.ts", "Using the skill tdd", "Using Other", "Writing its comments"],
    answer: '{"summary":"x","comments":[]}', error: null,
  });
});

test("Claude Code: why it failed", () => {
  expect(read("claude", [{ type: "result", is_error: true, result: "Please run /login" }])).toMatchObject({ answer: null, error: "Please run /login" });
});

test("Codex: what it runs and says, and its last message as the answer", () => {
  expect(read("codex", [
    { type: "thread.started" },
    item({ type: "agent_message", text: "I will look at it." }),
    item({ type: "tool_call", tool: "exec" }, "item.started"),
    item({ type: "command_execution", command: "/bin/zsh -lc 'cat a.js'" }, "item.started"),
    item({ type: "command_execution", command: "/bin/zsh -lc 'cat a.js'", aggregated_output: "secret" }),
    item({ type: "reasoning", text: "**Checking the loop**" }),
    item({ type: "agent_message", text: '{"comments":[]}' }),
    { type: "turn.completed" },
  ])).toEqual({ steps: ["I will look at it.", "Running cat a.js", "Checking the loop", "Writing its comments"], answer: '{"comments":[]}', error: null });
});

test("Codex: why it failed, but not its warnings", () => {
  expect(read("codex", [item({ type: "error", message: "careful" })])).toMatchObject({ error: null });
  expect(read("codex", [{ type: "error", message: "bad model" }, { type: "turn.failed", error: { message: "bad model" } }])).toMatchObject({ error: "bad model" });
});

test("Codex: a turn that failed has no answer, even if it said something before", () => {
  const said = item({ type: "agent_message", text: "I will look at it." });
  expect(read("codex", [said, { type: "turn.failed", error: { message: "usage limit" } }])).toMatchObject({ answer: null, error: "usage limit" });
  expect(read("codex", [said, { type: "error", message: "bad model" }, { type: "turn.failed" }])).toMatchObject({ answer: null, error: "bad model" });
  expect(read("codex", [said, { type: "turn.failed" }])).toMatchObject({ answer: null, error: "It did not say why." });
});

test("events in a shape that nobody expected are ignored", () => {
  for (const tool of ["claude", "codex"] as const)
    expect(read(tool, [{ type: "assistant" }, { type: "assistant", message: { content: [null, 3, { type: "tool_use" }] } }, { type: "item.started" }, { type: "item.completed", item: { type: "agent_message" } }, { type: "result" }, { type: "error" }]).answer).toBeNull();
});
