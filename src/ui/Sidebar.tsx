import { useState, type FormEvent } from "react";
import { AddBranch } from "./AddBranch";
import type { Worktree } from "../core/worktrees";
import type { ProjectSummary, WorktreeSummary } from "../server/api";
import type { PickedFolder } from "../server/folder-picker";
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
  /** Project whose "add branch or worktree" dialog is open. */
  const [adding, setAdding] = useState<string | null>(null);
  const hideBranch = async (p: ProjectSummary, w: WorktreeSummary) => {
    try {
      await call("DELETE", `/projects/${p.id}/branches?name=${encodeURIComponent(w.branch!)}`);
      if (w.id === selected) onSelect(null);
      await onChanged();
    } catch (e) {
      alert(messageOf(e));
    }
  };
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
              <button className="quiet reveal" aria-label={`Quitar ${p.name}`} title="Quitar de la lista" onClick={() => void remove(p)}>×</button>
              {p.available && (
                <button className="quiet plus-button" aria-label={`Agregar rama o worktree a ${p.name}`} title="Agregar rama o worktree" onClick={() => setAdding(p.id)}>+</button>
              )}
            </div>
            {p.error && <p className="note">{p.error}</p>}
            {p.worktrees.map((w) => (
              <div className="entry" key={w.id}>
                <button
                  className="worktree"
                  aria-current={w.id === selected}
                  disabled={w.missing}
                  title={w.error ?? (w.kind === "branch" ? `${w.branch} (sin worktree)` : w.path)}
                  onClick={() => onSelect(w.id)}
                >
                  <span className="branch">{branchName(w)}</span>
                  <span className="note">{describe(w)}</span>
                  {w.unread > 0 && <span className="unread">{plural(w.unread, "respuesta nueva", "respuestas nuevas")}</span>}
                </button>
                {w.kind === "branch" && (
                  <button className="quiet reveal" aria-label={`Quitar ${w.branch} de la lista`} title="Quitar de la lista. La rama no se borra." onClick={() => void hideBranch(p, w)}>×</button>
                )}
              </div>
            ))}
            {adding === p.id && (
              <AddBranch
                project={p}
                onClose={() => setAdding(null)}
                onOpen={async (wt) => {
                  await onChanged();
                  onSelect(wt);
                }}
              />
            )}
          </section>
        ))}
      </div>
      <AddProject onAdded={onChanged} />
    </nav>
  );
}

function describe(w: WorktreeSummary): string {
  if (w.error) return w.error;
  const parts = w.kind === "branch" ? ["Sin worktree"] : [];
  parts.push(w.files ? plural(w.files, "archivo", "archivos") : "Sin cambios");
  if (w.openComments) parts.push(plural(w.openComments, "comentario", "comentarios"));
  return parts.join(" · ");
}

/** Opens the folder dialog of the system. The form is for when there is none, or the folder was wrong. */
function AddProject({ onAdded }: { onAdded(): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = async (folder: string) => {
    try {
      await call("POST", "/projects", { path: folder });
      setPath("");
      setError(null);
      setOpen(false);
      await onAdded();
    } catch (e) {
      setPath(folder);
      setError(messageOf(e));
      setOpen(true);
    }
  };

  const pick = async () => {
    setPicking(true);
    try {
      const picked = await call<PickedFolder>("POST", "/pick-folder");
      if (picked.status === "picked") await add(picked.path);
      else if (picked.status === "unavailable") {
        setError(open ? "No pudimos abrir el selector de carpetas. Escribí la ruta." : null);
        setOpen(true);
      }
    } catch (e) {
      setError(messageOf(e));
      setOpen(true);
    }
    setPicking(false);
  };

  if (!open)
    return (
      <button className="add" disabled={picking} onClick={() => void pick()}>
        {picking ? "Eligiendo carpeta…" : "Agregar proyecto"}
      </button>
    );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void add(path);
  };
  return (
    <form className="add-form" onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <label>
        Carpeta del repo
        <input autoFocus value={path} placeholder="~/code/mi-api" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={!path.trim()}>Agregar</button>
        <button type="button" disabled={picking} onClick={() => void pick()}>Elegir carpeta</button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>Cancelar</button>
      </div>
    </form>
  );
}
