import type { Hunk } from "../core/diff";

export type LineRow = { kind: "line"; type: "ctx" | "add" | "del"; oldLine: number | null; newLine: number | null };
export type GapRow = { kind: "gap"; oldStart: number; newStart: number; count: number };
export type Row = LineRow | GapRow;

/** Unchanged lines to show even though they are far from a change. */
export interface Reveal {
  side: "old" | "new";
  from: number;
  to: number;
}

const CONTEXT = 3;

export function buildRows(hunks: Hunk[], newCount: number, revealed: Reveal[], full: boolean): Row[] {
  const rows: Row[] = [];
  let oldLine = 1;
  let newLine = 1;

  const unchanged = (count: number, isFirst: boolean, isLast: boolean) => {
    const isVisible = (i: number) =>
      full ||
      (!isFirst && i < CONTEXT) ||
      (!isLast && i >= count - CONTEXT) ||
      revealed.some((r) => {
        const line = (r.side === "old" ? oldLine : newLine) + i;
        return line >= r.from && line <= r.to;
      });
    let gap: GapRow | null = null;
    for (let i = 0; i < count; i++) {
      if (isVisible(i)) {
        gap = null;
        rows.push({ kind: "line", type: "ctx", oldLine: oldLine + i, newLine: newLine + i });
      } else if (gap) gap.count++;
      else rows.push((gap = { kind: "gap", oldStart: oldLine + i, newStart: newLine + i, count: 1 }));
    }
    oldLine += count;
    newLine += count;
  };

  hunks.forEach((h, index) => {
    const start = h.newLines ? h.newStart : h.newStart + 1;
    unchanged(start - newLine, index === 0, false);
    for (let i = 0; i < h.oldLines; i++) rows.push({ kind: "line", type: "del", oldLine: oldLine++, newLine: null });
    for (let i = 0; i < h.newLines; i++) rows.push({ kind: "line", type: "add", oldLine: null, newLine: newLine++ });
  });
  unchanged(newCount - newLine + 1, hunks.length === 0, true);
  return rows;
}

export interface Pair {
  left: Row | null;
  right: Row | null;
}

export function pairRows(rows: Row[]): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < rows.length; ) {
    const block = (type: LineRow["type"]) => {
      const from = i;
      while (i < rows.length && isType(rows[i]!, type)) i++;
      return rows.slice(from, i);
    };
    const deleted = block("del");
    const added = block("add");
    for (let k = 0; k < Math.max(deleted.length, added.length); k++) pairs.push({ left: deleted[k] ?? null, right: added[k] ?? null });
    if (deleted.length + added.length === 0) pairs.push({ left: rows[i]!, right: rows[i++]! });
  }
  return pairs;
}

const isType = (row: Row, type: LineRow["type"]) => row.kind === "line" && row.type === type;
