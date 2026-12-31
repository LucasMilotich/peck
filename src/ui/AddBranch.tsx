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
    <dialog ref={dialog} className="dialog" aria-label={`Add to ${project.name}`} onClose={onClose}>
      <header>
        <h2>Add to {project.name}</h2>
        <button className="quiet" aria-label="Close" onClick={onClose}>×</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {creating ? (
        <form onSubmit={create}>
          <p>
            Worktree for {creating.from === null ? "the branch" : "the new branch"} <code>{creating.branch}</code>
          </p>
          {creating.from !== null && (
            <label>
              Starts from
              <select value={creating.from} onChange={(e) => setCreating({ ...creating, from: e.target.value })}>
                {list!.branches.map((b) => <option key={b.name}>{b.name}</option>)}
              </select>
            </label>
          )}
          <label>
            Folder
            <input autoFocus value={path} spellCheck={false} onChange={(e) => setPath(e.target.value)} />
          </label>
          <div className="actions">
            <button className="primary" disabled={busy || !path.trim()}>{busy ? "Creating…" : "Create worktree"}</button>
            <button type="button" disabled={busy} onClick={() => { setCreating(null); setError(null); }}>Back</button>
          </div>
        </form>
      ) : (
        <>
          <label>
            Branch
            <input autoFocus value={search} placeholder="Search for a branch or type a new one" spellCheck={false} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {isNew && list.branches.length > 0 && (
            <button className="new-branch" onClick={() => startCreating(text, list.main ?? list.branches[0]!.name, false)}>
              Create branch <strong>{text}</strong>
            </button>
          )}
          <ul>
            {matches.slice(0, MAX_SHOWN).map((b) => (
              <li key={b.name}>
                <span className="branch" title={b.name}>{b.name}</span>
                {b.checkedOut && <span className="tag">Has worktree</span>}
                <button disabled={busy} aria-label={`View ${b.name}`} onClick={() => void open(() => call("POST", `${url}/branches`, { name: b.name }))}>View</button>
                {!b.checkedOut && (
                  <button disabled={busy} aria-label={`Create worktree for ${b.name}`} onClick={() => startCreating(b.name, null, b.remote)}>Create worktree</button>
                )}
              </li>
            ))}
          </ul>
          {list && matches.length === 0 && <p className="note">No branch matches.</p>}
          {matches.length > MAX_SHOWN && <p className="note">{matches.length - MAX_SHOWN} more. Type part of the name to find them.</p>}
          <p className="note">"View" shows the commits of the branch without touching your folders.</p>
        </>
      )}
    </dialog>
  );
}
