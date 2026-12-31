import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Agent } from "../server/agents";
import type { AiReview } from "../server/ai-review";
import { call, messageOf } from "./api";
import { useReview } from "./drafts";
import { plural } from "./Sidebar";

const LAST_AGENT = "peck-last-agent";

/** Chooses which AI reviews the changes, and what it should look at. */
export function AskAi({ onClose }: { onClose(): void }) {
  const { wt, drafts, reload } = useReview();
  const dialog = useRef<HTMLDialogElement>(null);
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [agent, setAgent] = useState("");
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialog.current!.showModal();
    call<Agent[]>("GET", "/agents").then((list) => {
      setAgents(list);
      const last = localStorage.getItem(LAST_AGENT);
      setAgent((list.find((a) => a.id === last) ?? list[0])?.id ?? "");
    }, (e) => setError(messageOf(e)));
  }, []);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await call("POST", `/wt/${wt}/ai`, { agent, focus }, { reviewKey: drafts.reviewKey });
      localStorage.setItem(LAST_AGENT, agent);
      await reload();
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="dialog" aria-label="AI review" onClose={onClose}>
      <header>
        <h2>AI review</h2>
        <button className="quiet" aria-label="Close" onClick={onClose}>×</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {agents?.length === 0 && (
        <p>To use this, install Claude Code, Codex or Gemini CLI and sign in to it. Peck uses the one you already have, with your account.</p>
      )}
      {agents && agents.length > 0 && (
        <form onSubmit={start}>
          <label>
            Reviewer
            <select value={agent} onChange={(e) => setAgent(e.target.value)}>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            What should it focus on? (optional)
            <textarea rows={3} value={focus} placeholder="For example: errors that are not handled" onChange={(e) => setFocus(e.target.value)} />
          </label>
          <p className="note">It gets your changes and can read the project, but not edit it. The code goes to its provider, as when you use it in the terminal.</p>
          <div className="actions">
            <button className="primary" disabled={busy}>{busy ? "Starting…" : "Start review"}</button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** How the review is going, or how it went. */
export function AiNotice({ ai, onSee }: { ai: AiReview; onSee(): void }) {
  const { wt, drafts, reload } = useReview();
  const [error, setError] = useState<string | null>(null);
  const clear = () => call("DELETE", `/wt/${wt}/ai`, undefined, { reviewKey: drafts.reviewKey }).then(reload).catch((e) => setError(messageOf(e)));
  const running = ai.status === "running";
  return (
    <div className="ai-notice" role="status" data-status={ai.status}>
      <div>
        {error && <p className="error">{error}</p>}
        {running && <p><span className="spinner" aria-hidden /> {ai.name} is reviewing the changes. You can keep working.</p>}
        {ai.status === "failed" && <p className="error">{ai.error}</p>}
        {ai.status === "done" && (
          <>
            <p><strong>{ai.name} {ai.added ? `left ${plural(ai.added, "comment", "comments")}` : "has nothing to comment"}.</strong> {ai.summary}</p>
            {ai.skipped > 0 && <p className="note">{plural(ai.skipped, "comment was", "comments were")} left out: they did not point to a line of the changes.</p>}
            {ai.omitted.length > 0 && <p className="note">Not reviewed, binary or too big: {ai.omitted.join(", ")}</p>}
          </>
        )}
      </div>
      {ai.status === "done" && ai.added > 0 && <button onClick={onSee}>See comments</button>}
      {running ? <button onClick={() => void clear()}>Stop</button> : <button className="quiet" aria-label="Close notice" onClick={() => void clear()}>×</button>}
    </div>
  );
}
