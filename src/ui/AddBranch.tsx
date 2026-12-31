import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BranchList, ProjectSummary } from "../server/api";
import { call, messageOf } from "./api";

const MAX_SHOWN = 100;

interface Props {
  project: ProjectSummary;
  onClose(): void;
  /** Something was opened or created: show it. */
  onOpen(wt: string): Promise<void>;
}

interface Creating {
  branch: string;
  /** Where a new branch starts, or null when the branch exists. */
  from: string | null;
}

/** Looks at any branch of the project, or creates a worktree for an existing or new one. */
export function AddBranch({ project, onClose, onOpen }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<BranchList | null>(null);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState<Creating | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/projects/${project.id}`;

  useEffect(() => {
    dialog.current!.showModal();
    call<BranchList>("GET", `${url}/branches`).then(setList, (e) => setError(messageOf(e)));
  }, [url]);

  const open = async (request: () => Promise<{ id: string }>) => {
    setBusy(true);
    try {
      const { id } = await request();
      await onOpen(id);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  const startCreating = (branch: string, from: string | null, remote: boolean) => {
    const local = remote ? branch.slice(branch.indexOf("/") + 1) : branch;
    setError(null);
    setCreating({ branch, from });
    setPath(`${list!.folder}/${list!.prefix}${local.replace(/[^\p{L}\p{N}._-]+/gu, "-")}`);
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void open(() => call("POST", `${url}/worktrees`, { ...creating!, path }));
  };

  const text = search.trim();
  const matches = list?.branches.filter((b) => b.name.toLowerCase().includes(text.toLowerCase())) ?? [];
  const isNew = list && text && !list.branches.some((b) => b.name === text);

  return (
    <dialog ref={dialog} className="dialog" aria-label={`Agregar a ${project.name}`} onClose={onClose}>
      <header>
        <h2>Agregar a {project.name}</h2>
        <button className="quiet" aria-label="Cerrar" onClick={onClose}>×</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {creating ? (
        <form onSubmit={create}>
          <p>
            Worktree para {creating.from === null ? "la rama" : "la rama nueva"} <code>{creating.branch}</code>
          </p>
          {creating.from !== null && (
            <label>
              Sale de
              <select value={creating.from} onChange={(e) => setCreating({ ...creating, from: e.target.value })}>
                {list!.branches.map((b) => <option key={b.name}>{b.name}</option>)}
              </select>
            </label>
          )}
          <label>
            Carpeta
            <input autoFocus value={path} spellCheck={false} onChange={(e) => setPath(e.target.value)} />
          </label>
          <div className="actions">
            <button className="primary" disabled={busy || !path.trim()}>{busy ? "Creando…" : "Crear worktree"}</button>
            <button type="button" disabled={busy} onClick={() => { setCreating(null); setError(null); }}>Volver</button>
          </div>
        </form>
      ) : (
        <>
          <label>
            Rama
            <input autoFocus value={search} placeholder="Buscá una rama o escribí una nueva" spellCheck={false} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {isNew && list.branches.length > 0 && (
            <button className="new-branch" onClick={() => startCreating(text, list.main ?? list.branches[0]!.name, false)}>
              Crear la rama <strong>{text}</strong>
            </button>
          )}
          <ul>
            {matches.slice(0, MAX_SHOWN).map((b) => (
              <li key={b.name}>
                <span className="branch" title={b.name}>{b.name}</span>
                {b.checkedOut && <span className="tag">Con worktree</span>}
                <button disabled={busy} aria-label={`Ver ${b.name}`} onClick={() => void open(() => call("POST", `${url}/branches`, { name: b.name }))}>Ver</button>
                {!b.checkedOut && (
                  <button disabled={busy} aria-label={`Crear worktree para ${b.name}`} onClick={() => startCreating(b.name, null, b.remote)}>Crear worktree</button>
                )}
              </li>
            ))}
          </ul>
          {list && matches.length === 0 && <p className="note">Ninguna rama coincide.</p>}
          {matches.length > MAX_SHOWN && <p className="note">Hay {matches.length - MAX_SHOWN} más. Escribí parte del nombre para encontrarlas.</p>}
          <p className="note">"Ver" muestra los commits de la rama sin tocar tus carpetas.</p>
        </>
      )}
    </dialog>
  );
}
