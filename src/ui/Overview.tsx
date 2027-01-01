import { useEffect, useRef, useState } from "react";
import type { ReviewState } from "../server/api";
import { Code } from "./Diff";
import { useDraftBody, useDrafts, useReview, type DraftView } from "./drafts";
import { Thread, whoOf, writerOf } from "./Thread";

interface Props {
  state: ReviewState;
  /** Only the threads that this one started. Null for all. */
  writer: string | null;
  onWriter(writer: string | null): void;
  /** Shows a thread, or a file when there is no thread, in the diff. */
  onGo(path: string, commentId: string | null): void;
}

export function Overview({ state, writer, onWriter, onGo }: Props) {
  const [all, setAll] = useState(false);
  const inDiff = new Set(state.files.map((f) => f.path));
  // A resolved comment with a new reply stays here even after it is read, so it does not vanish while reading.
  const surfaced = useRef(new Set<string>());
  for (const c of state.comments) if (c.messages.length > c.readCount) surfaced.current.add(c.id);
  const listed = state.comments.filter((c) => all || c.status === "open" || surfaced.current.has(c.id));
  const by = Map.groupBy(listed, (c) => writerOf(c.messages[0]!));
  // The chosen one stays, even when none of its comments is left.
  const writers = [...new Set([...by.keys(), ...(writer === null ? [] : [writer])])].sort((a, b) => Number(b === "You") - Number(a === "You") || a.localeCompare(b));
  const shown = writer === null ? listed : (by.get(writer) ?? []);
  const allDrafts = useDrafts().filter((d) => d.anchor);
  const drafts = writer === null || writer === "You" ? allDrafts : [];
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => void root.current?.scrollTo(0, 0), [writer]);

  return (
    <div className="overview" ref={root}>
      <div className="overview-head">
        <div className="segmented" role="group" aria-label="Which comments to show">
          <button aria-pressed={!all} onClick={() => setAll(false)}>Open</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>All</button>
        </div>
        <p className="note">Your LLM reads them with <code>review comments</code> and answers with <code>review reply</code>.</p>
      </div>
      {(writers.length > 1 || writer !== null) && (
        <div className="writers" role="group" aria-label="Written by">
          <button aria-pressed={writer === null} onClick={() => onWriter(null)}>Everyone <span className="count">{listed.length}</span></button>
          {writers.map((name) => {
            const first = state.comments.find((c) => writerOf(c.messages[0]!) === name)?.messages[0];
            return (
              <button key={name} aria-pressed={writer === name} onClick={() => onWriter(name)}>
                <span className="dot" data-who={first && whoOf(first)} aria-hidden />{name} <span className="count">{by.get(name)?.length ?? 0}</span>
              </button>
            );
          })}
        </div>
      )}
      {drafts.map((d) => (
        <DraftItem key={d.key} draft={d} onGo={inDiff.has(d.anchor!.path) ? () => onGo(d.anchor!.path, null) : null} />
      ))}
      {shown.map((c) => {
        const { code, side, startLine, endLine } = c.anchor;
        const where = place(c.path, c.startLine ?? startLine, c.endLine ?? endLine);
        const reachable = !c.outdated && inDiff.has(c.path);
        return (
          <section className="overview-item" key={c.id}>
            <header>
              {reachable ? <button className="link" onClick={() => onGo(c.path, c.id)}>{where}</button> : <span className="where">{where}</span>}
              {side === "old" && <span className="tag">Old side</span>}
              {c.outdated ? (
                <span className="tag" title="The code you commented on is gone. This is the original.">Outdated</span>
              ) : (
                !reachable && <span className="tag" title="The file no longer has changes in this review.">Not in the diff</span>
              )}
            </header>
            <pre>{code.map((line, i) => <div key={i}>{state.snippets[c.id]?.[i] ? <Code tokens={state.snippets[c.id]![i]} /> : line}{"\n"}</div>)}</pre>
            <Thread comment={c} />
          </section>
        );
      })}
      {shown.length + drafts.length === 0 && (
        <div className="blank">
          <h2>{writer !== null ? `No ${all ? "" : "open "}comments of ${writer}` : state.comments.length ? "No open comments left" : "No comments yet"}</h2>
          {writer === null && <p>To leave one, click a line number in the diff. Drag to select several.</p>}
        </div>
      )}
    </div>
  );
}

const place = (path: string, start: number, end: number) => `${path}:${start === end ? start : `${start}-${end}`}`;

function DraftItem({ draft, onGo }: { draft: DraftView; onGo: (() => void) | null }) {
  const { drafts } = useReview();
  const body = useDraftBody(draft.key);
  const { path, startLine, endLine, code } = draft.anchor!;
  if (!body.trim()) return null;
  const where = place(path, startLine, endLine);
  return (
    <section className="overview-item">
      <header>
        {onGo ? <button className="link" onClick={onGo}>{where}</button> : <span className="where">{where}</span>}
        <span className="tag">Draft</span>
      </header>
      <pre>{code.join("\n")}</pre>
      <div className="thread">
        <p className="body">{body}</p>
        <div className="actions"><button onClick={() => drafts.discard(draft.key)}>Discard</button></div>
      </div>
    </section>
  );
}
