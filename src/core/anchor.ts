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

/** Blank lines and lone braces match almost anywhere, so they are no evidence. */
const isTelling = (line: string) => /[\p{L}\p{N}]/u.test(line);
/** How far apart the surroundings may have grown and still be the same place. */
const MAX_GROWTH = 50;
/** Letters and digits that make a line unlikely to be repeated by chance. */
const DISTINCTIVE = 20;

/**
 * Finds where the commented code is now, or null when it cannot be told with confidence:
 * showing a comment on the wrong code is worse than showing it as outdated.
 */
export function relocate(a: Anchor, lines: string[]): { startLine: number; endLine: number } | null {
  const size = a.code.length;
  const matchesAt = (part: string[], at: number) => at >= 0 && at + part.length <= lines.length && part.every((line, k) => lines[at + k] === line);
  const before = a.before.toReversed();
  let candidates: { start: number; score: number }[] = [];
  for (let i = 0; i + size <= lines.length; i++) {
    if (!matchesAt(a.code, i)) continue;
    const score =
      before.filter((line, k) => isTelling(line) && lines[i - 1 - k] === line).length +
      a.after.filter((line, k) => isTelling(line) && lines[i + size + k] === line).length;
    candidates.push({ start: i, score });
  }

  // If its surroundings are still there, the code is either between them or gone.
  const spots = findSpots();
  if (spots.length) candidates = candidates.filter((c) => spots.some((s) => c.start >= s.from && c.start + size <= s.to));
  candidates.sort((x, y) => y.score - x.score || Math.abs(x.start + 1 - a.startLine) - Math.abs(y.start + 1 - a.startLine));
  const best = candidates[0];
  if (!best) return null;

  const evidence = [...a.before, ...a.after].filter(isTelling).length;
  const unique = candidates.length === 1 && a.code.join("").replace(/[^\p{L}\p{N}]/gu, "").length >= DISTINCTIVE;
  if (!spots.length && best.score < Math.ceil(evidence / 3) && !unique) return null;
  return { startLine: best.start + 1, endLine: best.start + size };

  /** Ranges (0-based, end excluded) between the original lines before and after the code. */
  function findSpots(): { from: number; to: number }[] {
    if (!a.before.some(isTelling) || !a.after.some(isTelling)) return [];
    const found: { from: number; to: number }[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!matchesAt(a.before, i)) continue;
      const from = i + a.before.length;
      for (let to = from; to <= from + size + MAX_GROWTH; to++) {
        if (!matchesAt(a.after, to)) continue;
        found.push({ from, to });
        break;
      }
    }
    return found;
  }
}
