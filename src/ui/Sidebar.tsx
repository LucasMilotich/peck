import { useState, type FormEvent } from "react";
import type { Worktree } from "../core/worktrees";
import type { ProjectSummary, WorktreeSummary } from "../server/api";
import { call, messageOf } from "./api";

export const branchName = (w: Worktree) => w.branch ?? `sin rama${w.head ? ` (${w.head.slice(0, 7)})` : ""}`;
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface Props {
  projects: ProjectSummary[];
  selected: string | null;
  onSelect(wt: string | null): void;
  onChanged(): Promise<void>;
}

export function Sidebar({ projects, selected, onSelect, onChanged }: Props) {
  const remove = async (p: ProjectSummary) => {
    if (!confirm(`¿Quitar ${p.name} de la lista? El repo y sus comentarios no se borran.`)) return;
    try {
      await call("DELETE", `/projects/${p.id}`);
      if (p.worktrees.some((w) => w.id === selected)) onSelect(null);
      await onChanged();
    } catch (e) {
      alert(messageOf(e));
    }
  };

  return (
    <nav className="sidebar" aria-label="Proyectos">
      <div className="projects">
        {projects.map((p) => (
          <section key={p.id}>
            <div className="project">
              <h2 title={p.commonDir}>{p.name}</h2>
              <button className="quiet" aria-label={`Quitar ${p.name}`} title="Quitar de la lista" onClick={() => void remove(p)}>×</button>
            </div>
            {p.error && <p className="note">{p.error}</p>}
            {p.worktrees.map((w) => (
              <button
                key={w.id}
                className="worktree"
                aria-current={w.id === selected}
                disabled={w.missing}
                title={w.error ?? w.path}
                onClick={() => onSelect(w.id)}
              >
                <span className="branch">{branchName(w)}</span>
                <span className="note">{describe(w)}</span>
                {w.unread > 0 && <span className="unread">{plural(w.unread, "respuesta nueva", "respuestas nuevas")}</span>}
              </button>
            ))}
          </section>
        ))}
      </div>
      <AddProject onAdded={onChanged} />
    </nav>
  );
}

function describe(w: WorktreeSummary): string {
  if (w.error) return w.error;
  const parts = [w.files ? plural(w.files, "archivo", "archivos") : "Sin cambios"];
  if (w.openComments) parts.push(plural(w.openComments, "comentario", "comentarios"));
  return parts.join(" · ");
}

function AddProject({ onAdded }: { onAdded(): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call("POST", "/projects", { path });
      setPath("");
      setError(null);
      setOpen(false);
      await onAdded();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  if (!open) return <button className="add" onClick={() => setOpen(true)}>Agregar proyecto</button>;
  return (
    <form className="add-form" onSubmit={(e) => void submit(e)} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <label>
        Carpeta del repo
        <input autoFocus value={path} placeholder="~/code/mi-api" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={!path.trim()}>Agregar</button>
        <button type="button" onClick={() => setOpen(false)}>Cancelar</button>
      </div>
    </form>
  );
}
