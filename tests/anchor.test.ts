import { expect, test } from "vitest";
import { makeAnchor, relocate } from "../src/core/anchor";
import { splitLines } from "../src/core/diff";

const lines = ["import a", "", "function f() {", "  return load()", "}", "", "function g() {", "  return 2", "}"];
const anchor = (start: number, end = start, from = lines) => makeAnchor("a.ts", "new", start, end, from);

test("stores the code and up to three lines of context", () => {
  expect(anchor(4, 5)).toEqual({
    path: "a.ts", side: "new", startLine: 4, endLine: 5,
    code: ["  return load()", "}"],
    before: ["import a", "", "function f() {"],
    after: ["", "function g() {", "  return 2"],
  });
  expect(() => anchor(9, 10)).toThrow();
  expect(() => anchor(0)).toThrow();
  expect(() => anchor(3, 2)).toThrow();
});

test("follows code pushed down by new lines", () => {
  expect(relocate(anchor(4, 5), ["x", "y", ...lines])).toEqual({ startLine: 6, endLine: 7 });
});

test("is lost when the code is edited or deleted", () => {
  expect(relocate(anchor(4), lines.with(3, "  return load(1)"))).toBeNull();
  expect(relocate(anchor(4), lines.toSpliced(3, 1))).toBeNull();
  expect(relocate(anchor(4), [])).toBeNull();
});

test("among duplicates, picks the best context and then the closest", () => {
  expect(relocate(anchor(9), ["function h() {", "  return 3", "}", ...lines])).toEqual({ startLine: 12, endLine: 12 });
  const same = ["a", "xxxx", "b", "a", "xxxx", "b", "a", "xxxx", "b"];
  expect(relocate(anchor(5, 5, same), same)).toEqual({ startLine: 5, endLine: 5 });
});

test("does not jump to an unrelated brace", () => {
  expect(relocate(anchor(5), ["while (1) {", "  stop()", "}", "const z = 1"])).toBeNull();
});

test("a blank line of context alone is not enough", () => {
  expect(relocate(anchor(5), ["while (1) {", "  stop()", "}", "", "const z = 1"])).toBeNull();
});

test("finds the only line of a one-line file", () => {
  expect(relocate(anchor(1, 1, ["}"]), ["}"])).toEqual({ startLine: 1, endLine: 1 });
});

test("line endings do not matter", () => {
  const text = lines.join("\n") + "\n";
  const a = anchor(4, 4, splitLines(text));
  expect(relocate(a, splitLines(text.replaceAll("\n", "\r\n")))).toEqual({ startLine: 4, endLine: 4 });
});

test("does not jump to the same statement in another function when the original was fixed", () => {
  const from = ["function a() {", "  if (!x) {", "    return null;", "  }", "  go();", "}", "function b() {", "  if (!x) {", "    return null;", "  }", "  stop();", "}"];
  expect(relocate(anchor(3, 3, from), from)).toEqual({ startLine: 3, endLine: 3 });
  expect(relocate(anchor(3, 3, from), from.with(2, "    throw new Error();"))).toBeNull();
  expect(relocate(anchor(3, 3, from), from.toSpliced(2, 1))).toBeNull();
});

test("a brace next to it is no evidence", () => {
  const from = ["function a() {", "  return null;", "}"];
  expect(relocate(anchor(2, 2, from), ["function b() {", "  go();", "  return null;", "}"])).toBeNull();
});

test("still follows the code when lines are added right next to it", () => {
  const from = ["one();", "two();", "check();", "three();", "four();"];
  expect(relocate(anchor(3, 3, from), ["one();", "two();", "NEW();", "check();", "NEW2();", "three();", "four();"])).toEqual({ startLine: 4, endLine: 4 });
  expect(relocate(anchor(3, 3, from), ["one();", "two();", "NEW();", "check();", "three();", "four();"])).toEqual({ startLine: 4, endLine: 4 });
});
