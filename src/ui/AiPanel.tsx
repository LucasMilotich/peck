import { useCallback, useEffect, useState } from "react";
import { DEFAULT_PREFS, type Prefs } from "../core/prefs";
import type { AiReview } from "../server/ai-review";
import type { ReviewerList, ReviewState } from "../server/api";
import { call, messageOf } from "./api";
import { useReview } from "./drafts";
import { Resizer } from "./Resizer";
import { ReviewerForm } from "./ReviewerForm";
import { plural } from "./Sidebar";

/** Reviews that ended while the panel was open, or that were seen later. */
const seen = new Set<string>();
const keyOf = (run: AiReview) => `${run.reviewer}:${run.startedAt}`;

/** What the button that opens the panel says while it is closed. */
export function aiStatus(runs: AiReview[]): string {
  const running = runs.filter((r) => r.status === "running").length;
  if (running) return ` · ${running} running`;
  return runs.some((r) => !seen.has(keyOf(r))) ? " · done" : "";
}

type ReviewerItem = ReviewerList["reviewers"][number];

interface Props {
  state: ReviewState;
  prefs: Prefs;
  /** Where it is shown. In a narrow window it only fits at the bottom. */
  side: Prefs["aiSide"];
  /** Room it has, when it is at the right. */
  room: number;
  focus: string;
  onFocus(focus: string): void;
  onPrefs(change: Partial<Prefs>, save?: boolean): void;
  onSee(): void;
}

/** Chooses which AIs review the changes, and shows how they do. */
export function AiPanel({ state, prefs, side, room, focus, onFocus, onPrefs, onSee }: Props) {
  const { wt, drafts, reload } = useReview();
  const [list, setList] = useState<ReviewerList | null>(null);
  /** Being changed, or "new". */
  const [editing, setEditing] = useState<ReviewerItem | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await call<ReviewerList>("GET", "/reviewers"));
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const { ai } = state;
  useEffect(() => ai.filter((r) => r.status !== "running").forEach((r) => seen.add(keyOf(r))), [ai]);

  const act = async (task: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    await task().catch((e) => setError(messageOf(e)));
    setBusy(false);
  };
  const runOf = (id: string) => ai.find((r) => r.reviewer === id);
  const ready = (list?.reviewers ?? []).filter((r) => r.selected && !r.problem && runOf(r.id)?.status !== "running");
  const start = () =>
    act(async () => {
      await call("POST", `/wt/${wt}/ai`, { reviewers: ready.map((r) => r.id), focus }, { reviewKey: drafts.reviewKey });
      await reload();
    });
  const clear = (id: string) =>
    act(async () => {
      await call("DELETE", `/wt/${wt}/ai/${id}`, undefined, { reviewKey: drafts.reviewKey });
      await reload();
    });
  const select = (id: string, selected: boolean) => {
    setList((l) => l && { ...l, reviewers: l.reviewers.map((r) => (r.id === id ? { ...r, selected } : r)) });
    void call("PUT", `/reviewers/${id}`, { selected }).catch((e) => setError(messageOf(e)));
  };

  const right = side === "right";
  const size = right ? "aiWidth" : "aiHeight";
  const move = `Move to ${prefs.aiSide === "right" ? "bottom" : "right"}`;
  return (
    <>
      <Resizer
        label="AI review size"
        edge={right ? "left" : "top"}
        width={right ? Math.min(prefs.aiWidth, room) : prefs.aiHeight}
        initial={DEFAULT_PREFS[size]}
        onResize={(value) => onPrefs({ [size]: value }, false)}
        onDone={(value) => onPrefs({ [size]: value })}
      />
      <aside className="ai-panel" aria-label="AI review" style={right ? { width: Math.min(prefs.aiWidth, room) } : { height: prefs.aiHeight }}>
        <header>
          <h2>AI review</h2>
          {side === prefs.aiSide && (
            <button className="quiet" aria-label={move} title={move} onClick={() => onPrefs({ aiSide: right ? "bottom" : "right" })}>{right ? "⬓" : "◨"}</button>
          )}
          <button className="quiet" aria-label="Close AI review" title="Close AI review" onClick={() => onPrefs({ aiOpen: false })}>×</button>
        </header>
        {editing && list ? (
          <ReviewerForm
            key={editing === "new" ? "new" : editing.id}
            reviewer={editing === "new" ? null : editing}
            tools={list.tools}
            projectId={state.projectId}
            hasFolder={state.worktree.kind === "worktree"}
            onSaved={async () => { await load(); await reload(); }}
            onClose={() => setEditing(null)}
          />
        ) : (
        <div className="ai-body">
          {error && <p className="error" role="alert">{error}</p>}
          {list?.reviewers.length === 0 && <p className="note">There are no reviewers yet.</p>}
          <div>
          <ul>
            {list?.reviewers.map((r) => (
              <ReviewerRow key={r.id} reviewer={r} tools={list.tools} run={runOf(r.id)} onSelect={(on) => select(r.id, on)} onClear={() => void clear(r.id)} onSee={onSee} onEdit={() => setEditing(r)} />
            ))}
          </ul>
          {list && <button className="quiet add-reviewer" onClick={() => setEditing("new")}>+ Add reviewer</button>}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void start(); }}>
            <label>
              Focus (optional)
              <textarea rows={2} value={focus} placeholder="For example: errors that are not handled" onChange={(e) => onFocus(e.target.value)} />
            </label>
            <button className="primary" disabled={busy || ready.length === 0 || state.files.length === 0}>Review with {ready.length}</button>
            <p className="note">Each reviewer gets your changes, and can read but not edit. The code goes to its provider.</p>
          </form>
        </div>
        )}
      </aside>
    </>
  );
}

interface RowProps {
  reviewer: ReviewerItem;
  tools: ReviewerList["tools"];
  run: AiReview | undefined;
  onSelect(selected: boolean): void;
  onClear(): void;
  onSee(): void;
  onEdit(): void;
}

function ReviewerRow({ reviewer, tools, run, onSelect, onClear, onSee, onEdit }: RowProps) {
  const tool = tools.find((t) => t.id === reviewer.tool)?.name;
  const about = [tool !== reviewer.name && tool, reviewer.model].filter(Boolean).join(" · ");
  return (
    <li className="reviewer">
      <div className="reviewer-head">
        <label>
          <input type="checkbox" checked={reviewer.selected && !reviewer.problem} disabled={reviewer.problem !== null} onChange={(e) => onSelect(e.target.checked)} />
          <span className="reviewer-name">{reviewer.name}</span>
        </label>
        <span className="note about" title={about}>{about}</span>
        <button className="quiet" aria-label={`Edit ${reviewer.name}`} title="Edit" onClick={onEdit}>✎</button>
      </div>
      {reviewer.problem && <p className="note">{reviewer.problem}</p>}
      {run && (
        <div className="run" role="status" data-status={run.status}>
          {run.status === "running" && <p><span className="spinner" aria-hidden /> Reviewing. You can keep working.</p>}
          {run.status === "failed" && <p className="error">{run.error}</p>}
          {run.status === "done" && (
            <>
              <p><strong>{run.added ? plural(run.added, "comment", "comments") : "Nothing to comment"}.</strong> {run.summary}</p>
              {run.skipped > 0 && <p className="note">{plural(run.skipped, "comment was", "comments were")} left out: they did not point to a line of the changes.</p>}
              {run.omitted.length > 0 && <p className="note">Not reviewed, binary or too big: {run.omitted.join(", ")}</p>}
              {run.missing.length > 0 && <p className="note">Not found here, so not used: {run.missing.join(", ")}</p>}
            </>
          )}
          <div className="actions">
            {run.status === "running" && <button onClick={onClear}>Stop</button>}
            {run.status === "done" && run.added > 0 && <button onClick={onSee}>See comments</button>}
            {run.status !== "running" && <button className="quiet" onClick={onClear}>Clear result</button>}
          </div>
        </div>
      )}
    </li>
  );
}
