import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { vi } from "vitest";
import { SYSTEM_FOLDERS } from "../../src/server/tools";

SYSTEM_FOLDERS.length = 0; // not the tools of whoever runs the tests

/** Puts a fake LLM tool first in the PATH, and hides the real ones. `script` is Node code that has the prompt in `prompt`. */
export async function fakeAgent(dir: string, name: string, script: string): Promise<void> {
  const bin = join(dir, "agents");
  await mkdir(bin, { recursive: true });
  const code = `#!${process.execPath}
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
const received = JSON.stringify({ prompt, args: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, nested: process.env.CLAUDECODE, env: process.env });
for (const file of ${JSON.stringify([join(dir, "asked.json"), join(dir, `asked-${name}.json`)])}) fs.writeFileSync(file, received); // not copied: another tool can be writing the first one
${script}
`;
  await writeFile(join(bin, name), code);
  await chmod(join(bin, name), 0o755);
  vi.stubEnv("HOME", dir);
  vi.stubEnv("PATH", [bin, "/usr/bin", "/bin"].join(delimiter));
}
export const answer = (value: unknown) => `console.log("Here it is:\\n\`\`\`json\\n" + ${JSON.stringify(JSON.stringify(value))} + "\\n\`\`\`");`;

/** A fake OpenCode: answers what Peck asks about its setup, and `script` does the review. Like the real one, it loses what does not fit in a pipe. */
export async function fakeOpencode(dir: string, setup: { config?: unknown; skills?: unknown[]; models?: string[]; fails?: string }, script = ""): Promise<void> {
  await fakeAgent(dir, "opencode", script);
  const bin = join(dir, "agents", "opencode");
  const code = `#!${process.execPath}
const fs = require("node:fs");
const answers = ${JSON.stringify({
    "debug config": JSON.stringify(setup.config ?? {}),
    "debug skill": JSON.stringify(setup.skills ?? []),
    models: (setup.models ?? []).join("\n"),
  })};
const asked = process.argv.slice(2).join(" ");
if (asked in answers) {
  const start = Date.now();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  fs.appendFileSync(${JSON.stringify(join(dir, "queries.jsonl"))}, JSON.stringify({ asked, start, end: Date.now(), cwd: process.cwd(), project: process.env.OPENCODE_DISABLE_PROJECT_CONFIG }) + "\\n");
  ${setup.fails ? `console.error(${JSON.stringify(setup.fails)}); process.exit(1);` : ""}
  const text = answers[asked];
  fs.writeSync(1, fs.fstatSync(1).isFile() ? text : text.slice(0, 65536));
  process.exit(0);
}

`;
  const review = (await readFile(bin, "utf8")).split("\n").slice(2).join("\n"); // without its first two lines, already here
  await writeFile(bin, code + review);
}
