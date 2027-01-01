import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_PREFS, type Prefs } from "../core/prefs";
import type { Reviewer, ToolId } from "../core/reviewers";
import type { AiReview, AiStep } from "../server/ai-review";
import type { ReviewerList, ReviewState } from "../server/api";
import { call, messageOf, usePolling } from "./api";
import { useReview } from "./drafts";
import { Icon } from "./Icon";
import { Resizer } from "./Resizer";
import { chosenOf, ExtrasPicker, ReviewerForm, useExtras, type Chosen } from "./ReviewerForm";
import { plural } from "./Sidebar";
import { reviewerColor } from "./Thread";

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
  /** Shows the comments of a reviewer. */
  onSee(name: string): void;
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
  const start = (reviewers = ready) =>
    act(async () => {
      await saving.current;
      await call("POST", `/wt/${wt}/ai`, { reviewers: reviewers.map((r) => r.id), focus }, { reviewKey: drafts.reviewKey });
      await reload();
    });
  /** The tools whose sign in is open in the browser. */
  const [signingIn, setSigningIn] = useState<ToolId[]>([]);
  const cancelled = useRef(new Set<ToolId>());
  const latest = useRef({ ai, list, start });
  latest.current = { ai, list, start };
  const signIn = async (tool: ToolId) => {
    setError(null);
    cancelled.current.delete(tool);
    setSigningIn((all) => [...all, tool]);
    try {
      await call("POST", `/tools/${tool}/login`);
      // What was waiting for it goes on.
      const now = latest.current;
      const waiting = (now.list?.reviewers ?? []).filter((r) => r.tool === tool && now.ai.some((run) => run.reviewer === r.id && run.needsLogin));
      if (waiting.length) await now.start(waiting);
    } catch (e) {
      if (!cancelled.current.has(tool)) setError(messageOf(e));
    }
    setSigningIn((all) => all.filter((t) => t !== tool));
  };
  const cancelSignIn = (tool: ToolId) => {
    cancelled.current.add(tool);
    void call("DELETE", `/tools/${tool}/login`).catch((e) => setError(messageOf(e)));
  };
  const clear = (id: string) =>
    act(async () => {
      await call("DELETE", `/wt/${wt}/ai/${id}`, undefined, { reviewKey: drafts.reviewKey });
      await reload();
    });
  /** The last change to a reviewer. A review waits for it, and does not start if it fails. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const change = (id: string, fields: Partial<Pick<Reviewer, "selected" | "own" | "project">>) => {
    setList((l) => l && { ...l, reviewers: l.reviewers.map((r) => (r.id === id ? { ...r, ...fields, project: { ...r.project, ...fields.project } } : r)) });
    const saved = saving.current.catch(() => {}).then(() => call("PUT", `/reviewers/${id}`, fields));
    saving.current = saved;
    saved.catch(async (e) => {
      setError(messageOf(e));
      // Back to what is saved, once nothing is being saved: before that, it would undo the changes made meanwhile.
      let last;
      do {
        last = saving.current;
        await last.catch(() => {});
        await load();
      } while (saving.current !== last);
      saving.current = Promise.resolve();
    });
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
            <button className="quiet" aria-label={move} title={move} onClick={() => onPrefs({ aiSide: right ? "bottom" : "right" })}><Icon name={right ? "dockBottom" : "dockRight"} /></button>
          )}
          <button className="quiet" aria-label="Close AI review" title="Close AI review" onClick={() => onPrefs({ aiOpen: false })}><Icon name="close" /></button>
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
              <ReviewerRow key={r.id} reviewer={r} tools={list.tools} run={runOf(r.id)} projectId={state.projectId} hasFolder={state.worktree.kind === "worktree"} onSelect={(selected) => change(r.id, { selected })} onChoose={({ own, project }) => change(r.id, { own, project: { [state.projectId]: project } })} onClear={() => void clear(r.id)} onSee={() => onSee(runOf(r.id)!.name)} onEdit={() => setEditing(r)} signingIn={signingIn.includes(r.tool)} onSignIn={() => void signIn(r.tool)} onCancelSignIn={() => cancelSignIn(r.tool)} />
            ))}
          </ul>
          {list && <button className="quiet add-reviewer" onClick={() => setEditing("new")}><Icon name="plus" />Add reviewer</button>}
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
  projectId: string;
  hasFolder: boolean;
  onSelect(selected: boolean): void;
  onChoose(chosen: Chosen): void;
  onClear(): void;
  onSee(): void;
  onEdit(): void;
  signingIn: boolean;
  onSignIn(): void;
  onCancelSignIn(): void;
}

/** What each tool lets you choose. The rest have nothing to show next to the reviewer. */
const CHOICES: Partial<Record<ToolId, { agent: boolean }>> = { claude: { agent: true }, opencode: { agent: true }, codex: { agent: false }, local: { agent: true } };

function ReviewerRow({ reviewer, tools, run, projectId, hasFolder, onSelect, onChoose, onClear, onSee, onEdit, signingIn, onSignIn, onCancelSignIn }: RowProps) {
  const tool = tools.find((t) => t.id === reviewer.tool)?.name;
  const [choosing, setChoosing] = useState(false);
  const [detailed, setDetailed] = useState(false);
  const choices = reviewer.selected && !reviewer.problem && run?.status !== "running" ? CHOICES[reviewer.tool] : undefined;
  const chosen = chosenOf(reviewer, projectId);
  const skills = chosen.own.skills.length + chosen.project.skills.length;
  const summary = [
    choices?.agent && (chosen.project.agent ?? chosen.own.agent ?? "No agent"),
    skills ? plural(skills, "skill", "skills") : choices?.agent ? "no skills" : "No skills",
  ].filter(Boolean).join(" · ");
  const about = [tool !== reviewer.name && tool, reviewer.model].filter(Boolean).join(" · ");
  return (
    <li className="reviewer">
      <div className="reviewer-head">
        <label>
          <input type="checkbox" checked={reviewer.selected && !reviewer.problem} disabled={reviewer.problem !== null} onChange={(e) => onSelect(e.target.checked)} />
          <span className="dot" data-who={reviewerColor(reviewer.name)} aria-hidden />
          <span className="reviewer-name">{reviewer.name}</span>
        </label>
        <span className="note about" title={about}>{about}</span>
        <button className="quiet" aria-label={`Edit ${reviewer.name}`} title="Edit" onClick={onEdit}><Icon name="pencil" /></button>
      </div>
      {reviewer.problem && <p className="note">{reviewer.problem}</p>}
      {choices && (
        <button className="quiet choices" aria-expanded={choosing} title="Choose its agent and skills" onClick={() => setChoosing(!choosing)}><Icon name={choosing ? "down" : "right"} />{summary}</button>
      )}
      {choices && choosing && <Choices tool={reviewer.tool} toolName={tool!} hasFolder={hasFolder} chosen={chosen} onChange={onChoose} />}
      {run && (
        <div className="run" role="status" data-status={run.status}>
          {run.status === "running" && <p><span className="spinner" aria-hidden /> Reviewing<Elapsed since={run.startedAt} />. You can keep working.</p>}
          {run.status === "failed" && !run.needsLogin && <p className="error">{run.error}</p>}
          {run.needsLogin && (signingIn ? <p><span className="spinner" aria-hidden /> Finish in the browser. The review starts by itself after that.</p> : <p>You are not signed in to {tool}.</p>)}
          {run.status === "done" && (
            <>
              <p><strong>{run.added ? plural(run.added, "comment", "comments") : "Nothing to comment"}.</strong> {run.summary}</p>
              {run.skipped > 0 && <p className="note">{plural(run.skipped, "comment was", "comments were")} left out: they did not point to a line of the changes.</p>}
              {run.omitted.length > 0 && <p className="note">Not reviewed, binary or too big: {run.omitted.join(", ")}</p>}
              {run.missing.length > 0 && <p className="note">Not found here, so not used: {run.missing.join(", ")}</p>}
            </>
          )}
          {detailed && <Steps reviewer={reviewer.id} since={run.startedAt} running={run.status === "running"} />}
          <div className="actions">
            {run.status === "running" && <button onClick={onClear}>Stop</button>}
            {run.needsLogin && (signingIn ? <button onClick={onCancelSignIn}>Cancel</button> : <button className="primary" onClick={onSignIn}>Sign in</button>)}
            {run.status === "done" && run.added > 0 && <button onClick={onSee}>See comments</button>}
            {run.status !== "running" && <button className="quiet" onClick={onClear}>Clear result</button>}
            <button className="quiet" aria-expanded={detailed} onClick={() => setDetailed(!detailed)}>{detailed ? "Hide details" : "Show details"}</button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Apart from the row, to look for them only when they are shown: some tools are slow. */
function Choices({ tool, ...rest }: { tool: ToolId; toolName: string; hasFolder: boolean; chosen: Chosen; onChange(chosen: Chosen): void }) {
  return <div className="reviewer-choices"><ExtrasPicker found={useExtras(tool)} {...rest} /></div>;
}

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden> · {clock(now - Date.parse(since))}</span>;
}

/** What the reviewer has done until now, the last at the bottom. */
function Steps({ reviewer, since, running }: { reviewer: string; since: string; running: boolean }) {
  const { wt } = useReview();
  const [steps, setSteps] = useState<AiStep[]>([]);
  // When it ends, it asks once more for the last ones.
  usePolling(async () => setSteps(await call<AiStep[]>("GET", `/wt/${wt}/ai/${reviewer}`)), running ? 1_000 : 3_600_000);
  return (
    <div className="steps" aria-live="off">
      <ol>{steps.map((s, i) => <li key={i}><time>{clock(Date.parse(s.at) - Date.parse(since))}</time><span>{s.text}</span></li>)}</ol>
    </div>
  );
}
