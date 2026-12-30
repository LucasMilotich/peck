import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { makeAnchor, relocate, type Side } from "../core/anchor";
import type { Prefs } from "../core/config";
import type { LocatedComment } from "../core/reviews";
import type { Token } from "../highlight";
import type { OpenedFile } from "../server/api";
import { newKey, useDrafts, useReview } from "./drafts";
import { buildRows, pairRows, type GapRow, type LineRow, type Reveal, type Row } from "./rows";
import { plural } from "./Sidebar";
import { NewComment, Thread } from "./Thread";

const STEP = 20;
const CONTEXT = 3;

interface Props {
  content: OpenedFile;
  view: Prefs["view"];
  full: boolean;
  revealed: Reveal[];
  onReveal(r: Reveal): void;
  comments: LocatedComment[];
  focusId: string | null;
}

interface Selection {
  side: Side;
  /** Where it started and where it is now, in any order. */
  from: number;
  to: number;
}

const textOf = (lines: Token[][]) => lines.map((tokens) => tokens.map((t) => t[0]).join(""));

export function Diff({ content, view, full, revealed, onReveal, comments, focusId }: Props) {
  const { drafts } = useReview();
  const { hunks, oldTokens, newTokens } = content;
  const { path } = content.file;
  const lines = useMemo(() => ({ old: textOf(oldTokens), new: textOf(newTokens) }), [oldTokens, newTokens]);

  const allDrafts = useDrafts();
  const fileDrafts = useMemo(
    () =>
      allDrafts.flatMap(({ key, open, anchor }) =>
        anchor?.path === path ? [{ key, open, anchor, place: relocate(anchor, lines[anchor.side]) }] : [],
      ),
    [allDrafts, path, lines],
  );

  /** What goes under each line. */
  const under = new Map<string, ReactNode[]>();
  const shown: Reveal[] = [...revealed];
  const put = (side: Side, start: number, end: number, reveal: boolean, node: ReactNode) => {
    const key = `${side}:${end}`;
    under.set(key, [...(under.get(key) ?? []), node]);
    if (reveal) shown.push({ side, from: start - CONTEXT, to: end + CONTEXT });
  };
  for (const c of comments)
    put(c.anchor.side, c.startLine!, c.endLine!, c.status === "open" || c.messages.length > c.readCount || c.id === focusId, <Thread key={c.id} comment={c} />);
  for (const d of fileDrafts)
    if (d.place)
      put(d.anchor.side, d.place.startLine, d.place.endLine, true, <NewComment key={d.key} draftKey={d.key} open={d.open} anchor={d.anchor} place={d.place} />);

  const { selection, onPress, onEnter } = useLineSelection((side, start, end, replaces) => {
    if (replaces && !drafts.body(replaces).trim()) drafts.discard(replaces);
    const same = fileDrafts.find((d) => d.anchor.side === side && d.place?.startLine === start && d.place.endLine === end);
    const key = same?.key ?? newKey();
    drafts.open(key, makeAnchor(path, side, start, end, lines[side]));
    return key;
  });
  const isSelected = (side: Side, line: number | null) =>
    selection?.side === side && line !== null && line >= Math.min(selection.from, selection.to) && line <= Math.max(selection.from, selection.to);

  const rows = buildRows(hunks, newTokens.length, shown, full);
  const lost = fileDrafts.filter((d) => !d.place);

  /** `label` is off for the repeated number of an unchanged line. */
  const num = (row: LineRow | null, side: Side, target: Side = side, label = true) => {
    const line = row && (side === "old" ? row.oldLine : row.newLine);
    const type = row?.type ?? "none";
    if (!row || line === null) return <td className="num" data-type={type} />;
    const targetLine = (target === "old" ? row.oldLine : row.newLine)!;
    return (
      <td
        className="num"
        data-type={type}
        data-selected={isSelected(target, targetLine) || undefined}
        role={label ? "button" : undefined}
        aria-label={label ? `Comentar línea ${line}${target === "old" ? " (lado viejo)" : ""}` : undefined}
        onMouseDown={(e) => onPress(e, target, targetLine)}
        onMouseEnter={() => onEnter(target, targetLine)}
      >
        {line}
      </td>
    );
  };
  const code = (row: LineRow | null, side: Side) => {
    if (!row) return <td className="code" data-type="none" />;
    const line = side === "old" ? row.oldLine! : row.newLine!;
    return (
      <td className="code" data-type={row.type} data-selected={isSelected(side, line) || undefined}>
        <Code tokens={(side === "old" ? oldTokens : newTokens)[line - 1]} />
      </td>
    );
  };
  const threadsAt = (side: Side, line: number | null | undefined) => (line ? under.get(`${side}:${line}`) : undefined);

  const unifiedRow = (row: LineRow) => {
    const side = row.type === "del" ? "old" : "new";
    const threads = [...(threadsAt("old", row.oldLine) ?? []), ...(threadsAt("new", row.newLine) ?? [])];
    return (
      <Fragment key={keyOf(row)}>
        <tr data-type={row.type}>
          {num(row, "old", side, row.type === "del")}
          {num(row, "new", side)}
          {code(row, side)}
        </tr>
        {threads.length > 0 && <tr className="threads"><td colSpan={3}>{threads}</td></tr>}
      </Fragment>
    );
  };
  const splitRow = (left: LineRow | null, right: LineRow | null) => {
    const oldThreads = threadsAt("old", left?.oldLine);
    const newThreads = threadsAt("new", right?.newLine);
    return (
      <Fragment key={keyOf((left ?? right)!)}>
        <tr>
          {num(left, "old")}
          {code(left, "old")}
          {num(right, "new")}
          {code(right, "new")}
        </tr>
        {(oldThreads || newThreads) && (
          <tr className="threads">
            <td colSpan={2}>{oldThreads}</td>
            <td colSpan={2}>{newThreads}</td>
          </tr>
        )}
      </Fragment>
    );
  };
  const gap = (row: GapRow, span: number) => <Gap key={keyOf(row)} row={row} total={newTokens.length} span={span} onReveal={onReveal} />;

  return (
    <>
      {lost.map((d) => <NewComment key={d.key} draftKey={d.key} open={d.open} anchor={d.anchor} place={null} />)}
      {rows.length === 0 ? (
        <p className="message">{content.file.status === "added" ? "Archivo vacío." : "No cambió ninguna línea."}</p>
      ) : view === "unified" ? (
        <table className="diff" data-view="unified">
          <colgroup><col className="num" /><col className="num" /><col /></colgroup>
          <tbody>{rows.map((row) => (row.kind === "gap" ? gap(row, 3) : unifiedRow(row)))}</tbody>
        </table>
      ) : (
        <table className="diff" data-view="split">
          <colgroup><col className="num" /><col /><col className="num" /><col /></colgroup>
          <tbody>
            {pairRows(rows).map(({ left, right }) =>
              left?.kind === "gap" ? gap(left, 4) : splitRow(left as LineRow | null, right as LineRow | null),
            )}
          </tbody>
        </table>
      )}
    </>
  );
}

/** Click, drag or shift+click on line numbers. `onSelect` returns the key of the draft it opened. */
function useLineSelection(onSelect: (side: Side, start: number, end: number, replaces: string | null) => string) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const last = useRef<{ side: Side; line: number; key: string } | null>(null);
  const latest = useRef(onSelect);
  latest.current = onSelect;

  const finish = (s: Selection, replaces: string | null) => {
    const key = latest.current(s.side, Math.min(s.from, s.to), Math.max(s.from, s.to), replaces);
    last.current = { side: s.side, line: s.from, key };
  };

  useEffect(() => {
    if (!selection) return;
    const onUp = () => {
      setSelection(null);
      finish(selection, null);
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [selection]);

  return {
    selection,
    onPress(e: MouseEvent, side: Side, line: number) {
      if (e.button !== 0) return;
      e.preventDefault(); // no text selection while dragging
      if (e.shiftKey && last.current?.side === side) finish({ side, from: last.current.line, to: line }, last.current.key);
      else setSelection({ side, from: line, to: line });
    },
    onEnter(side: Side, line: number) {
      setSelection((s) => (s?.side === side ? { ...s, to: line } : s));
    },
  };
}

const keyOf = (row: Row) => (row.kind === "gap" ? `gap${row.newStart}` : `${row.oldLine}:${row.newLine}`);

function Code({ tokens = [] }: { tokens: Token[] | undefined }) {
  return tokens.map(([text, light, dark], i) =>
    light || dark ? <span key={i} style={{ color: `light-dark(${light}, ${dark})` }}>{text}</span> : text,
  );
}

/** Hidden unchanged lines. The first gap has nothing above it to continue from, nor the last one below. */
function Gap({ row, total, span, onReveal }: { row: GapRow; total: number; span: number; onReveal(r: Reveal): void }) {
  const from = row.newStart;
  const to = row.newStart + row.count - 1;
  const reveal = (a: number, b: number) => onReveal({ side: "new", from: a, to: b });
  return (
    <tr className="gap">
      <td colSpan={span}>
        {row.count > STEP && from > 1 && (
          <button aria-label={`Mostrar ${STEP} líneas hacia abajo`} title={`Mostrar ${STEP} más`} onClick={() => reveal(from, from + STEP - 1)}>↓</button>
        )}
        {row.count > STEP && to < total && (
          <button aria-label={`Mostrar ${STEP} líneas hacia arriba`} title={`Mostrar ${STEP} más`} onClick={() => reveal(to - STEP + 1, to)}>↑</button>
        )}
        <button onClick={() => reveal(from, to)}>Mostrar {plural(row.count, "línea sin cambios", "líneas sin cambios")}</button>
      </td>
    </tr>
  );
}
