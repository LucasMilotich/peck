export type Side = "old" | "new";

export interface Anchor {
  path: string;
  side: Side;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  code: string[];
  before: string[];
  after: string[];
}

const CONTEXT = 3;

export function makeAnchor(path: string, side: Side, start: number, end: number, lines: string[]): Anchor {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length)
    throw new Error(`Líneas inválidas: ${start}-${end} (el archivo tiene ${lines.length}).`);
  return {
    path,
    side,
    startLine: start,
    endLine: end,
    code: lines.slice(start - 1, end),
    before: lines.slice(Math.max(0, start - 1 - CONTEXT), start - 1),
    after: lines.slice(end, end + CONTEXT),
  };
}

/** Finds where the commented code is now, or null when it cannot be told with confidence. */
export function relocate(a: Anchor, lines: string[]): { startLine: number; endLine: number } | null {
  const size = a.code.length;
  const before = a.before.toReversed();
  const candidates: { start: number; score: number }[] = [];
  for (let i = 0; i + size <= lines.length; i++) {
    if (!a.code.every((line, k) => lines[i + k] === line)) continue;
    // Blank lines match almost anywhere, so they are no evidence.
    const score =
      before.filter((line, k) => line.trim() && lines[i - 1 - k] === line).length +
      a.after.filter((line, k) => line.trim() && lines[i + size + k] === line).length;
    candidates.push({ start: i + 1, score });
  }
  candidates.sort((x, y) => y.score - x.score || Math.abs(x.start - a.startLine) - Math.abs(y.start - a.startLine));
  const best = candidates[0];
  if (!best) return null;
  const hadContext = [...a.before, ...a.after].some((line) => line.trim());
  const distinctive = candidates.length === 1 && a.code.join("").replace(/\s/g, "").length >= 4;
  if (best.score === 0 && hadContext && !distinctive) return null;
  return { startLine: best.start, endLine: best.start + size - 1 };
}
