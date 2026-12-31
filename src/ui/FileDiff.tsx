import { useContext, useEffect, useState, type Ref } from "react";
import type { Prefs } from "../core/prefs";
import type { ChangedFile } from "../core/diff";
import type { LocatedComment } from "../core/reviews";
import type { OpenedFile } from "../server/api";
import { call, messageOf } from "./api";
import { Diff } from "./Diff";
import { ReviewContext } from "./drafts";
import { Icon } from "./Icon";
import { Stats } from "./FileList";
import type { Reveal } from "./rows";
import { plural } from "./Sidebar";

const HUGE = 1_500;
const ROW_HEIGHT = 20;
const RETRY_MS = 3_000;

interface Props {
  ref: Ref<HTMLElement>;
  wt: string;
  file: ChangedFile;
  filesVersion: string;
  view: Prefs["view"];
  near: boolean;
  /** Comments that have a line in this file. */
  comments: LocatedComment[];
  viewed: boolean;
  /** It was marked as read, and then it changed. */
  changedSinceViewed: boolean;
  /** Thread the user asked to see. A new object each time. */
  focus: { id: string | null } | null;
  onCollapse(): void;
}

export function FileDiff({ ref, wt, file, filesVersion, view, near, comments, viewed, changedSinceViewed, focus, onCollapse }: Props) {
  const { drafts, reload } = useContext(ReviewContext)!;
  /** What the user just chose, until the server confirms it. */
  const [marking, setMarking] = useState<boolean | null>(null);
  const read = marking ?? viewed;
  const [collapsed, setCollapsed] = useState(read);
  const [forced, setForced] = useState(false);
  const [full, setFull] = useState(false);
  const [revealed, setRevealed] = useState<Reveal[]>([]);
  const [content, setContent] = useState<OpenedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const changes = file.additions + file.deletions;
  const held = changes > HUGE && !forced;
  const wanted = near && !collapsed && !held;

  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    call<OpenedFile>("GET", `/wt/${wt}/file?path=${encodeURIComponent(file.path)}`).then(
      (c) => {
        if (stale) return;
        setContent(c);
        setError(null);
      },
      (e) => {
        if (stale) return;
        setError(messageOf(e));
        retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      },
    );
    return () => {
      stale = true;
      clearTimeout(retry);
    };
  }, [wanted, wt, file.path, filesVersion, attempt]);

  useEffect(() => setCollapsed(read), [read]);
  useEffect(() => {
    if (!focus) return;
    setCollapsed(false);
    setForced(true);
  }, [focus]);

  const open = comments.filter((c) => c.status === "open").length;
  const toggle = () => {
    if (!collapsed) onCollapse();
    setCollapsed(!collapsed);
  };

  const mark = async (next: boolean) => {
    if (next && !collapsed) onCollapse();
    setMarking(next);
    try {
      // The fingerprint says what was on screen, in case the file has just changed.
      const body = { path: file.path, viewed: next, fingerprint: content?.fingerprint ?? null };
      await call("PUT", `/wt/${wt}/viewed`, body, { reviewKey: drafts.reviewKey });
      await reload();
    } catch (e) {
      alert(messageOf(e));
    }
    setMarking(null);
  };

  return (
    <section className="file" ref={ref} data-path={file.path} aria-label={file.path}>
      <header>
        <button className="quiet chevron" aria-expanded={!collapsed} aria-label={`${collapsed ? "Expand" : "Collapse"} ${file.path}`} onClick={toggle}>
          <Icon name={collapsed ? "right" : "down"} />
        </button>
        <h3>{file.oldPath && <><span className="old-path">{file.oldPath}</span> → </>}{file.path}</h3>
        {open > 0 && <span className="tag">{plural(open, "comment", "comments")}</span>}
        {changedSinceViewed && !read && <span className="tag changed">Changed since you read it</span>}
        <Stats add={file.additions} del={file.deletions} />
        {content && !content.omitted && !collapsed && !held && file.status !== "added" && file.status !== "deleted" && (
          <button className="quiet" onClick={() => setFull(!full)}>{full ? "Only changes" : "Full file"}</button>
        )}
        <label className="viewed">
          <input type="checkbox" checked={read} disabled={marking !== null} onChange={(e) => void mark(e.target.checked)} />
          Read
        </label>
      </header>
      {collapsed ? null : held ? (
        <p className="message">
          {changes} changed lines. <button onClick={() => setForced(true)}>Show diff</button>
        </p>
      ) : error && !content ? (
        <p className="message" role="alert">{error}</p>
      ) : !content ? (
        <div style={{ height: estimateHeight(file) }} />
      ) : content.omitted ? (
        <p className="message">{OMITTED[content.omitted]}</p>
      ) : content.hunks.length === 0 && changes > 0 ? (
        <p className="message">Only the line endings changed.</p>
      ) : (
        <Diff
          content={content}
          view={view}
          full={full}
          revealed={revealed}
          onReveal={(r) => setRevealed((old) => [...old, r])}
          comments={comments}
          focusId={focus?.id ?? null}
        />
      )}
    </section>
  );
}

const OMITTED = {
  binary: "Binary file: it cannot be shown.",
  large: "The file is over 1 MB: it is not shown.",
  submodule: "This is another git repo: its content is not shown here.",
};

function estimateHeight(file: ChangedFile): number {
  if (file.binary || file.kind === "submodule") return 44;
  const context = file.status === "modified" || file.status === "renamed" ? 8 : 0;
  return Math.max(1, file.additions + file.deletions + context) * ROW_HEIGHT;
}
