import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { vi } from "vitest";

/** Puts a fake LLM tool first in the PATH, and hides the real ones. `script` is Node code that has the prompt in `prompt`. */
export async function fakeAgent(dir: string, name: string, script: string): Promise<void> {
  const bin = join(dir, "agents");
  await mkdir(bin, { recursive: true });
  const code = `#!${process.execPath}
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(join(dir, "asked.json"))}, JSON.stringify({ prompt, args: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, nested: process.env.CLAUDECODE }));
${script}
`;
  await writeFile(join(bin, name), code);
  await chmod(join(bin, name), 0o755);
  vi.stubEnv("HOME", dir);
  vi.stubEnv("PATH", [bin, "/usr/bin", "/bin"].join(delimiter));
}
export const answer = (value: unknown) => `console.log("Here it is:\\n\`\`\`json\\n" + ${JSON.stringify(JSON.stringify(value))} + "\\n\`\`\`");`;
