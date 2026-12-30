import { expect, test } from "vitest";
import type { Hunk } from "../src/core/diff";
import { buildRows, pairRows, type Row } from "../src/ui/rows";

/** Compact notation: " 1:1" context, "-2" deleted, "+2" added, "~4:5x10" a gap of 10 lines. */
const show = (rows: Row[]) =>
  rows.map((r) =>
    r.kind === "gap" ? `~${r.oldStart}:${r.newStart}x${r.count}` : r.type === "del" ? `-${r.oldLine}` : r.type === "add" ? `+${r.newLine}` : ` ${r.oldLine}:${r.newLine}`,
  );
const change = (oldStart: number, oldLines: number, newStart: number, newLines: number): Hunk => ({ oldStart, oldLines, newStart, newLines });

test("numbers context, deleted and added lines, with gaps around", () => {
  // 40 lines; line 10 replaced by two, line 30 deleted.
  const rows = buildRows([change(10, 1, 10, 2), change(30, 1, 30, 0)], 40, [], false);
  expect(show(rows)).toEqual([
    "~1:1x6", " 7:7", " 8:8", " 9:9", "-10", "+10", "+11", " 11:12", " 12:13", " 13:14",
    "~14:15x13", " 27:28", " 28:29", " 29:30", "-30", " 31:31", " 32:32", " 33:33", "~34:34x7",
  ]);
});

test("whole file added or deleted has no gaps", () => {
  expect(show(buildRows([change(0, 0, 1, 2)], 2, [], false))).toEqual(["+1", "+2"]);
  expect(show(buildRows([change(1, 2, 0, 0)], 0, [], false))).toEqual(["-1", "-2"]);
});

test("a pure insertion keeps the line before it as context", () => {
  expect(show(buildRows([change(2, 0, 3, 1)], 4, [], false))).toEqual([" 1:1", " 2:2", "+3", " 3:4"]);
});

test("a file without line changes is one gap", () => {
  expect(show(buildRows([], 5, [], false))).toEqual(["~1:1x5"]);
  expect(buildRows([], 0, [], false)).toEqual([]);
});

test("revealing lines shrinks or splits a gap", () => {
  const hunks = [change(50, 1, 50, 1)];
  expect(show(buildRows(hunks, 50, [{ side: "new", from: 27, to: 46 }], false))[0]).toBe("~1:1x26");
  const split = show(buildRows([change(1, 0, 2, 1)], 60, [{ side: "old", from: 30, to: 31 }], false));
  expect(split.filter((r) => r.startsWith("~"))).toEqual(["~5:6x25", "~32:33x28"]);
  expect(split).toContain(" 30:31");
});

test("the full file has no gaps", () => {
  const rows = buildRows([change(10, 1, 10, 2)], 41, [], true);
  expect(rows).toHaveLength(42);
  expect(rows.every((r) => r.kind === "line")).toBe(true);
});

test("pairs deletions with additions side by side", () => {
  const pairs = pairRows(buildRows([change(2, 2, 2, 3)], 5, [], false));
  expect(pairs.map((p) => [p.left && show([p.left])[0], p.right && show([p.right])[0]])).toEqual([
    [" 1:1", " 1:1"],
    ["-2", "+2"],
    ["-3", "+3"],
    [null, "+4"],
    [" 4:5", " 4:5"],
  ]);
});
