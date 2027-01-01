import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Anchor } from "../core/anchor";
import type { LocatedComment, Message } from "../core/reviews";
import { ApiError, call, messageOf } from "./api";
import { editKey, replyKey, useDraftBody, useDraftFailed, useDrafts, useReview } from "./drafts";

export const linesLabel = (start: number, end: number) => (start === end ? `Line ${start}` : `Lines ${start}–${end}`);

const isSubmit = (e: KeyboardEvent) => e.key === "Enter" && (e.metaKey || e.ctrlKey);

export function Thread({ comment: c }: { comment: LocatedComment }) {
  const { wt, drafts, reload, onChanged } = useReview();
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const key = replyKey(c.id);
  const reply = useDrafts().find((d) => d.key === key);
  const url = `/wt/${wt}/comments/${c.id}`;

  const act = async (method: string, path: string, body?: unknown) => {
    try {
      await call(method, url + path, body, { reviewKey: drafts.reviewKey });
      setError(null);
      await reload();
      onChanged();
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    }
  };

  const unread = c.messages.length - c.readCount;
  const seenAsNew = useRef(new Set<string>());
  for (const m of c.messages.slice(c.readCount)) seenAsNew.current.add(m.id);
  useEffect(() => {
    if (unread > 0) setExpanded(true); // a folded thread would hide the new reply
  }, [unread]);
  useEffect(() => {
    if (unread <= 0) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      call("POST", `${url}/read`, undefined, { reviewKey: drafts.reviewKey }).then(onChanged, () => {});
    });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, [unread, url, onChanged, drafts]);

  const resolved = c.status === "resolved";
  if (resolved && !expanded && unread <= 0)
    return (
      <div className="thread folded" ref={root} data-thread={c.id}>
        <span className="tag">Resolved</span>
        <span className="excerpt">{c.messages[0]!.body}</span>
        <button className="quiet" onClick={() => setExpanded(true)}>Show</button>
      </div>
    );

  return (
    <div className="thread" ref={root} data-thread={c.id}>
      {c.startLine !== null && c.startLine !== c.endLine && <p className="note">{linesLabel(c.startLine, c.endLine!)}</p>}
      {c.messages.map((m) => (
        <MessageView key={m.id} draftKey={editKey(c.id, m.id)} message={m} isNew={seenAsNew.current.has(m.id)} onEdit={(body) => act("PATCH", `/messages/${m.id}`, { body, draft: editKey(c.id, m.id) })} />
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      {reply?.open ? (
        <Composer
          draftKey={key}
          label="Reply"
          onSubmit={async (body) => {
            if (await act("POST", "/replies", { body, draft: key })) drafts.discard(key);
          }}
        />
      ) : (
        <div className="actions">
          {!resolved && !reply && c.messages.every((m) => m.author === "llm") && (
            <button className="soft" title="Tells your LLM that you agree, so it fixes this when it reads your comments" onClick={() => void act("POST", "/replies", { body: "Please fix this." })}>Ask to fix</button>
          )}
          <button onClick={() => drafts.open(key, null)}>{reply ? "Keep writing" : "Reply"}</button>
          <button onClick={() => void act("PATCH", "", { status: resolved ? "open" : "resolved" }).then(() => setExpanded(false))}>
            {resolved ? "Reopen" : "Resolve"}
          </button>
          <button className="quiet delete" onClick={() => confirm("Delete the comment and all its replies?") && void act("DELETE", "")}>Delete</button>
          {resolved && <button className="quiet" onClick={() => setExpanded(false)}>Hide</button>}
        </div>
      )}
    </div>
  );
}

interface MessageProps {
  draftKey: string;
  message: Message;
  isNew: boolean;
  onEdit(body: string): Promise<boolean>;
}

/** The color of each reviewer, in the order they are seen: with four or fewer, all are different. */
const reviewerColors = new Map<string, number>();

/** Decides its color: the user, the LLM that writes the code, or one of the reviewers. */
export function whoOf({ author, by }: Message): string {
  if (author === "user") return "user";
  return by ? reviewerColor(by) : "llm";
}

export const writerOf = ({ author, by }: Message) => (author === "user" ? "You" : (by ?? "LLM"));

export function reviewerColor(by: string): string {
  if (!reviewerColors.has(by)) reviewerColors.set(by, reviewerColors.size % 4);
  return `reviewer-${reviewerColors.get(by)}`;
}

function MessageView({ draftKey, message: m, isNew, onEdit }: MessageProps) {
  const { drafts } = useReview();
  const edit = useDrafts().find((d) => d.key === draftKey);
  const name = writerOf(m);
  return (
    <article className="message-item" data-who={whoOf(m)}>
      <header>
        <span className="avatar" data-initial={[...name][0]!.toUpperCase()} aria-hidden />
        <strong>{name}</strong>
        <time dateTime={m.createdAt} className="note">{formatTime(m.createdAt)}{m.editedAt && " · edited"}</time>
        {isNew && <span className="tag new">New</span>}
        {m.author === "user" && !edit?.open && (
          <button className="quiet" onClick={() => drafts.open(draftKey, null, m.body)}>{edit ? "Keep editing" : "Edit"}</button>
        )}
      </header>
      {edit?.open ? (
        <Composer
          draftKey={draftKey}
          label="Save"
          onSubmit={async (body) => {
            if (await onEdit(body)) drafts.discard(draftKey);
          }}
        />
      ) : (
        <p className="body">{withCode(m.body)}</p>
      )}
    </article>
  );
}

/** Shows `code` between backticks as code. */
const withCode = (body: string) => body.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

function formatTime(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("en", { day: "numeric", month: "short" })} ${time}`;
}

interface ComposerProps {
  draftKey: string;
  label: string;
  disabled?: boolean;
  onSubmit(body: string): Promise<void>;
}

function Composer({ draftKey, label, disabled = false, onSubmit }: ComposerProps) {
  const { drafts } = useReview();
  const body = useDraftBody(draftKey);
  const failed = useDraftFailed(draftKey);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  // The editor can move elsewhere in the page when the code changes: it keeps the focus.
  useLayoutEffect(() => {
    const el = input.current!;
    if (drafts.focus === draftKey && el.checkVisibility()) {
      drafts.focus = null;
      el.focus();
    }
    return () => {
      if (document.activeElement === el) drafts.focus = draftKey;
    };
  }, [drafts, draftKey]);

  const submit = async () => {
    if (disabled || sending || !body.trim()) return;
    setSending(true);
    await drafts.settle(draftKey);
    await onSubmit(body);
    setSending(false);
  };

  return (
    <div className="composer">
      <textarea
        ref={input}
        aria-label={label}
        placeholder="Write your comment"
        value={body}
        onChange={(e) => drafts.write(draftKey, e.target.value)}
        onKeyDown={(e) => {
          if (isSubmit(e)) void submit();
          else if (e.key === "Escape") drafts.close(draftKey);
        }}
      />
      <div className="actions">
        <button className="primary" disabled={disabled || sending || !body.trim()} onClick={() => void submit()}>{label}</button>
        <button onClick={() => drafts.discard(draftKey)}>Discard</button>
        {failed ? (
          <span className="error" role="status">Not saved yet: the app is not responding. Still trying.</span>
        ) : (
          <span className="note">Saved automatically as a draft. Esc closes it.</span>
        )}
      </div>
    </div>
  );
}

interface NewCommentProps {
  draftKey: string;
  open: boolean;
  anchor: Anchor;
  /** Where the code is now, or null if it is gone. */
  place: { startLine: number; endLine: number } | null;
}

export function NewComment({ draftKey, open, anchor, place }: NewCommentProps) {
  const { wt, drafts, reload, onChanged } = useReview();
  const [error, setError] = useState<string | null>(null);

  const submit = async (body: string) => {
    if (!place) return;
    try {
      await call("POST", `/wt/${wt}/comments`, { path: anchor.path, side: anchor.side, ...place, body, draft: draftKey, expectedCode: anchor.code }, { reviewKey: drafts.reviewKey });
      drafts.discard(draftKey);
      await reload();
      onChanged();
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof ApiError && e.status === 409) await reload().catch(() => {});
    }
  };

  if (!open) return <FoldedDraft draftKey={draftKey} anchor={anchor} />;
  return (
    <div className="thread">
      {place ? (
        <p className="note">{linesLabel(place.startLine, place.endLine)}</p>
      ) : (
        <p className="error" role="alert">The code changed: what you were commenting on is gone. Copy the text and comment on another line, or discard it.</p>
      )}
      {error && place && <p className="error" role="alert">{error}</p>}
      <Composer draftKey={draftKey} label="Comment" disabled={!place} onSubmit={submit} />
    </div>
  );
}

function FoldedDraft({ draftKey, anchor }: { draftKey: string; anchor: Anchor }) {
  const { drafts } = useReview();
  const body = useDraftBody(draftKey);
  return (
    <div className="thread folded">
      <span className="tag">Draft</span>
      <span className="excerpt">{body}</span>
      <button className="quiet" onClick={() => drafts.open(draftKey, anchor)}>Keep writing</button>
      <button className="quiet" onClick={() => drafts.discard(draftKey)}>Discard</button>
    </div>
  );
}
