import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Anchor } from "../core/anchor";
import type { LocatedComment, Message } from "../core/reviews";
import { ApiError, call, messageOf } from "./api";
import { editKey, replyKey, useDraftBody, useDraftFailed, useDrafts, useReview } from "./drafts";

export const linesLabel = (start: number, end: number) => (start === end ? `Línea ${start}` : `Líneas ${start}–${end}`);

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
        <span className="tag">Resuelto</span>
        <span className="excerpt">{c.messages[0]!.body}</span>
        <button className="quiet" onClick={() => setExpanded(true)}>Mostrar</button>
      </div>
    );

  return (
    <div className="thread" ref={root} data-thread={c.id}>
      {c.startLine !== null && c.startLine !== c.endLine && <p className="note">{linesLabel(c.startLine, c.endLine!)}</p>}
      {c.messages.map((m) => (
        <MessageView key={m.id} draftKey={editKey(c.id, m.id)} message={m} isNew={seenAsNew.current.has(m.id)} onEdit={(body) => act("PATCH", `/messages/${m.id}`, { body })} />
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      {reply?.open ? (
        <Composer
          draftKey={key}
          label="Responder"
          onSubmit={async (body) => {
            if (await act("POST", "/replies", { body })) drafts.discard(key);
          }}
        />
      ) : (
        <div className="actions">
          <button onClick={() => drafts.open(key, null)}>{reply ? "Seguir escribiendo" : "Responder"}</button>
          <button onClick={() => void act("PATCH", "", { status: resolved ? "open" : "resolved" }).then(() => setExpanded(false))}>
            {resolved ? "Reabrir" : "Resolver"}
          </button>
          <button className="quiet" onClick={() => confirm("¿Borrar el comentario y todas sus respuestas?") && void act("DELETE", "")}>Borrar</button>
          {resolved && <button className="quiet" onClick={() => setExpanded(false)}>Ocultar</button>}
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

function MessageView({ draftKey, message: m, isNew, onEdit }: MessageProps) {
  const { drafts } = useReview();
  const edit = useDrafts().find((d) => d.key === draftKey);
  return (
    <article className="message-item" data-author={m.author}>
      <header>
        <strong>{m.author === "user" ? "Vos" : "LLM"}</strong>
        <time dateTime={m.createdAt} className="note">{formatTime(m.createdAt)}{m.editedAt && " · editado"}</time>
        {isNew && <span className="tag new">Nueva</span>}
        {m.author === "user" && !edit?.open && (
          <button className="quiet" onClick={() => drafts.open(draftKey, null, m.body)}>{edit ? "Seguir editando" : "Editar"}</button>
        )}
      </header>
      {edit?.open ? (
        <Composer
          draftKey={draftKey}
          label="Guardar"
          onSubmit={async (body) => {
            if (await onEdit(body)) drafts.discard(draftKey);
          }}
        />
      ) : (
        <p className="body">{m.body}</p>
      )}
    </article>
  );
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("es", { day: "numeric", month: "short" })} ${time}`;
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
    await onSubmit(body);
    setSending(false);
  };

  return (
    <div className="composer">
      <textarea
        ref={input}
        aria-label={label}
        placeholder="Escribí tu comentario"
        value={body}
        onChange={(e) => drafts.write(draftKey, e.target.value)}
        onKeyDown={(e) => {
          if (isSubmit(e)) void submit();
          else if (e.key === "Escape") drafts.close(draftKey);
        }}
      />
      <div className="actions">
        <button className="primary" disabled={disabled || sending || !body.trim()} onClick={() => void submit()}>{label}</button>
        <button onClick={() => drafts.discard(draftKey)}>Descartar</button>
        {failed ? (
          <span className="error" role="status">Todavía sin guardar: la app no responde. Seguimos probando.</span>
        ) : (
          <span className="note">Se guarda solo como borrador. Esc lo cierra.</span>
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
      await call("POST", `/wt/${wt}/comments`, { path: anchor.path, side: anchor.side, ...place, body, expectedCode: anchor.code }, { reviewKey: drafts.reviewKey });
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
        <p className="error" role="alert">El código cambió: lo que comentabas ya no está. Copiá el texto y comentá otra línea, o descartalo.</p>
      )}
      {error && place && <p className="error" role="alert">{error}</p>}
      <Composer draftKey={draftKey} label="Comentar" disabled={!place} onSubmit={submit} />
    </div>
  );
}

function FoldedDraft({ draftKey, anchor }: { draftKey: string; anchor: Anchor }) {
  const { drafts } = useReview();
  const body = useDraftBody(draftKey);
  return (
    <div className="thread folded">
      <span className="tag">Borrador</span>
      <span className="excerpt">{body}</span>
      <button className="quiet" onClick={() => drafts.open(draftKey, anchor)}>Seguir escribiendo</button>
      <button className="quiet" onClick={() => drafts.discard(draftKey)}>Descartar</button>
    </div>
  );
}
