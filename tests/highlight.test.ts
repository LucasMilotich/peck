import { expect, test } from "vitest";
import { splitLines } from "../src/core/diff";
import { highlight } from "../src/highlight";

const colors = async (path: string, text: string) => new Set((await highlight(path, text)).flat().map((t) => t[2])).size;

test.each([
  ["a.ts", "const x: string = 'hi';"],
  ["dir/Dockerfile", "FROM node:22\nRUN echo hi"],
  ["a.py", "def f():\n  return 'x'"],
  ["a.mjs", "export const a = 1"],
  ["tsconfig.json", '{ "a": 1 }'],
  ["a.hpp", "int main() { return 0; }"],
])("colors %s", async (path, text) => {
  expect(await colors(path, text)).toBeGreaterThan(1);
});

test("unknown files are plain text", async () => {
  expect(await highlight("a.unknownext", "const x = 1\n\ny")).toEqual([[["const x = 1", "", ""]], [["", "", ""]], [["y", "", ""]]]);
});

test("a multiline comment keeps its color on the second line", async () => {
  const [first, second] = await highlight("a.ts", "/* one\n const x = 1 */");
  expect(second![0]![2]).toBe(first![0]![2]);
  expect(second).toHaveLength(1);
});

test("very long files are plain text", async () => {
  expect(await colors("a.ts", "const x = 'a'\n".repeat(10_001))).toBe(1);
});

test.each(["const a = 1;\r\n\r\n  b()\r\n", "a\rb\n'c'", "", "\n", "const s = `\n${1}\n`"])("tokens rebuild every line of %j", async (text) => {
  expect((await highlight("a.ts", text)).map((l) => l.map((t) => t[0]).join(""))).toEqual(splitLines(text));
});
