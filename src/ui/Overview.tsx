import { useRef, useState } from "react";
import type { ReviewState } from "../server/api";
import { Code } from "./Diff";
import { useDraftBody, useDrafts, useReview, type DraftView } from "./drafts";
import { Thread } from "./Thread";

interface Props {
  state: ReviewState;
  /** Shows a thread, or a file when there is no thread, in the diff. */
  onGo(path: string, commentId: string | null): void;
}

export function Overview({ state, onGo }: Props) {
  const [all, setAll] = useState(false);
  const inDiff = new Set(state.files.map((f) => f.path));
  // A resolved comment with a new reply stays here even after it is read, so it does not vanish while reading.
  const surfaced = useRef(new Set<string>());
  for (const c of state.comments) if (c.messages.length > c.readCount) surfaced.current.add(c.id);
  const shown = state.comments.filter((c) => all || c.status === "open" || surfaced.current.has(c.id));
  const drafts = useDrafts().filter((d) => d.anchor);

  return (
    <div className="overview">
      <div className="overview-head">
        <div className="segmented" role="group" aria-label="Which comments to show">
          <button aria-pressed={!all} onClick={() => setAll(false)}>Open</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>All</button>
        </div>
        <p className="note">Your LLM reads them with <code>review comments</code> and answers with <code>review reply</code>.</p>
      </div>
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
          <h2>{state.comments.length ? "No open comments left" : "No comments yet"}</h2>
          <p>To leave one, click a line number in the diff. Drag to select several.</p>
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
