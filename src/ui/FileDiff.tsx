import { memo, useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import type { Prefs } from "../core/config";
import type { ChangedFile } from "../core/diff";
import type { Token } from "../highlight";
import type { OpenedFile } from "../server/api";
import { call, messageOf } from "./api";
import { Stats } from "./FileList";
import { buildRows, pairRows, type GapRow, type LineRow, type Reveal, type Row } from "./rows";
import { plural } from "./Sidebar";

const HUGE = 1_500;
const STEP = 20;
const ROW_HEIGHT = 20;

interface Props {
  ref: Ref<HTMLElement>;
  wt: string;
  file: ChangedFile;
  filesVersion: string;
  view: Prefs["view"];
  near: boolean;
  onCollapse(): void;
}

export function FileDiff({ ref, wt, file, filesVersion, view, near, onCollapse }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [forced, setForced] = useState(false);
  const [full, setFull] = useState(false);
  const [revealed, setRevealed] = useState<Reveal[]>([]);
  const [content, setContent] = useState<OpenedFile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const changes = file.additions + file.deletions;
  const held = changes > HUGE && !forced;
  const wanted = near && !collapsed && !held;

  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    call<OpenedFile>("GET", `/wt/${wt}/file?path=${encodeURIComponent(file.path)}`).then(
      (c) => {
        if (stale) return;
        setContent(c);
        setError(null);
      },
      (e) => !stale && setError(messageOf(e)),
    );
    return () => {
      stale = true;
    };
  }, [wanted, wt, file.path, filesVersion]);

  const toggle = () => {
    if (!collapsed) onCollapse();
    setCollapsed(!collapsed);
  };

  return (
    <section className="file" ref={ref} data-path={file.path} aria-label={file.path}>
      <header>
        <button className="quiet chevron" aria-expanded={!collapsed} aria-label={`${collapsed ? "Expandir" : "Colapsar"} ${file.path}`} onClick={toggle}>
          {collapsed ? "▸" : "▾"}
        </button>
        <h3>{file.oldPath && <><span className="old-path">{file.oldPath}</span> → </>}{file.path}</h3>
        <Stats add={file.additions} del={file.deletions} />
        {content && !content.omitted && !collapsed && !held && file.status !== "added" && file.status !== "deleted" && (
          <button className="quiet" onClick={() => setFull(!full)}>{full ? "Solo cambios" : "Archivo completo"}</button>
        )}
      </header>
      {collapsed ? null : held ? (
        <p className="message">
          Son {changes} líneas cambiadas. <button onClick={() => setForced(true)}>Mostrar diff</button>
        </p>
      ) : error && !content ? (
        <p className="message" role="alert">{error}</p>
      ) : !content ? (
        <div style={{ height: estimateHeight(file) }} />
      ) : content.omitted ? (
        <p className="message">{OMITTED[content.omitted]}</p>
      ) : (
        <Diff content={content} view={view} full={full} revealed={revealed} onReveal={(r) => setRevealed((old) => [...old, r])} />
      )}
    </section>
  );
}

const OMITTED = {
  binary: "Archivo binario: no se puede mostrar.",
  large: "El archivo pesa más de 1 MB: no se muestra.",
  submodule: "Es otro repo de git: su contenido no se muestra acá.",
};

function estimateHeight(file: ChangedFile): number {
  if (file.binary || file.kind === "submodule") return 44;
  const context = file.status === "modified" || file.status === "renamed" ? 8 : 0;
  return Math.max(1, file.additions + file.deletions + context) * ROW_HEIGHT;
}

interface DiffProps {
  content: OpenedFile;
  view: Prefs["view"];
  full: boolean;
  revealed: Reveal[];
  onReveal(r: Reveal): void;
}

const Diff = memo(function Diff({ content, view, full, revealed, onReveal }: DiffProps) {
  const { hunks, oldTokens, newTokens } = content;
  const rows = useMemo(() => buildRows(hunks, newTokens.length, revealed, full), [hunks, newTokens, revealed, full]);
  if (rows.length === 0) return <p className="message">{content.file.status === "added" ? "Archivo vacío." : "No cambió ninguna línea."}</p>;

  const code = (row: LineRow, side: "old" | "new") =>
    side === "old" ? <Code tokens={oldTokens[row.oldLine! - 1]} /> : <Code tokens={newTokens[row.newLine! - 1]} />;

  if (view === "unified")
    return (
      <table className="diff" data-view="unified">
        <colgroup><col className="num" /><col className="num" /><col /></colgroup>
        <tbody>
          {rows.map((row) =>
            row.kind === "gap" ? (
              <Gap key={keyOf(row)} row={row} total={newTokens.length} span={3} onReveal={onReveal} />
            ) : (
              <tr key={keyOf(row)} data-type={row.type}>
                <Num line={row.oldLine} type={row.type} />
                <Num line={row.newLine} type={row.type} />
                <td className="code">{code(row, row.type === "del" ? "old" : "new")}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    );

  return (
    <table className="diff" data-view="split">
      <colgroup><col className="num" /><col /><col className="num" /><col /></colgroup>
      <tbody>
        {pairRows(rows).map(({ left, right }) => {
          const first = (left ?? right)!;
          if (first.kind === "gap") return <Gap key={keyOf(first)} row={first} total={newTokens.length} span={4} onReveal={onReveal} />;
          return (
            <tr key={keyOf(first)}>
              <Cell row={left as LineRow | null} side="old">{left && code(left as LineRow, "old")}</Cell>
              <Cell row={right as LineRow | null} side="new">{right && code(right as LineRow, "new")}</Cell>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});

const keyOf = (row: Row) => (row.kind === "gap" ? `gap${row.newStart}` : `${row.oldLine}:${row.newLine}`);

function Num({ line, type }: { line: number | null; type: string }) {
  return <td className="num" data-type={type}>{line}</td>;
}

function Cell({ row, side, children }: { row: LineRow | null; side: "old" | "new"; children: ReactNode }) {
  const type = row?.type ?? "none";
  return (
    <>
      <Num line={row && (side === "old" ? row.oldLine : row.newLine)} type={type} />
      <td className="code" data-type={type}>{children}</td>
    </>
  );
}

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
