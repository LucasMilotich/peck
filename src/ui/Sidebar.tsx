import logo from "../../assets/icon.svg";
import { useState, type FormEvent } from "react";
import { AddBranch } from "./AddBranch";
import type { Worktree } from "../core/worktrees";
import type { ProjectSummary, WorktreeSummary } from "../server/api";
import type { PickedFolder } from "../server/folder-picker";
import { call, messageOf } from "./api";
import { Icon } from "./Icon";
import { PanelHead } from "./PanelHead";
import { matches, Search } from "./Search";

export const branchName = (w: Worktree) => w.branch ?? `no branch${w.head ? ` (${w.head.slice(0, 7)})` : ""}`;
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface Props {
  projects: ProjectSummary[];
  selected: string | null;
  collapsed: boolean;
  onToggle(): void;
  onSelect(wt: string | null): void;
  onChanged(): Promise<void>;
}

export function Sidebar({ projects, selected, collapsed, onToggle, onSelect, onChanged }: Props) {
  /** Project whose "add branch or worktree" dialog is open. */
  const [adding, setAdding] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const shown = projects.flatMap((p) => {
    if (matches(search, p.name)) return [p];
    const worktrees = p.worktrees.filter((w) => matches(search, describeForSearch(p, w)));
    return worktrees.length ? [{ ...p, worktrees }] : [];
  });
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
    if (!confirm(`Remove ${p.name} from the list? The repo and its comments are not deleted.`)) return;
    try {
      await call("DELETE", `/projects/${p.id}`);
      if (projects.find((o) => o.id === p.id)?.worktrees.some((w) => w.id === selected)) onSelect(null);
      await onChanged();
    } catch (e) {
      alert(messageOf(e));
    }
  };

  return (
    <nav className="sidebar" aria-label="Projects">
      {!collapsed && <div className="brand"><img src={logo} alt="Peck" width={30} /><span aria-hidden>Peck</span></div>}
      <PanelHead name="Projects" collapsed={collapsed} onToggle={onToggle}>
        {projects.length > 0 && <Search label="Search projects and branches" value={search} onChange={setSearch} />}
      </PanelHead>
      {!collapsed && <>
      <div className="projects">
        {projects.length > 0 && shown.length === 0 && <p className="note no-match">Nothing matches.</p>}
        {shown.map((p) => (
          <section key={p.id}>
            <div className="project">
              <h2 title={p.commonDir}>{p.name}</h2>
              <button className="quiet reveal" aria-label={`Remove ${p.name}`} title="Remove from the list" onClick={() => void remove(p)}><Icon name="close" /></button>
              {p.available && (
                <button className="quiet plus-button" aria-label={`Add branch or worktree to ${p.name}`} title="Add branch or worktree" onClick={() => setAdding(p.id)}><Icon name="plus" /></button>
              )}
            </div>
            {p.error && <p className="note">{p.error}</p>}
            {p.worktrees.map((w) => (
              <div className="entry" key={w.id}>
                <button
                  className="worktree"
                  aria-current={w.id === selected}
                  disabled={w.missing}
                  title={w.error ?? (w.kind === "branch" ? `${w.branch} (no worktree)` : w.path)}
                  onClick={() => onSelect(w.id)}
                >
                  <span className="branch">{branchName(w)}</span>
                  <span className="note">{describe(w)}</span>
                  {w.unread > 0 && <span className="unread">{plural(w.unread, "new reply", "new replies")}</span>}
                </button>
                {w.kind === "branch" && (
                  <button className="quiet reveal" aria-label={`Remove ${w.branch} from the list`} title="Remove from the list. The branch is not deleted." onClick={() => void hideBranch(p, w)}><Icon name="close" /></button>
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
      </>}
    </nav>
  );
}

const describeForSearch = (p: ProjectSummary, w: WorktreeSummary) =>
  `${p.name} ${branchName(w)} ${w.kind === "worktree" ? w.path.slice(w.path.lastIndexOf("/") + 1) : ""}`;

function describe(w: WorktreeSummary): string {
  if (w.error) return w.error;
  const parts = w.kind === "branch" ? ["No worktree"] : [];
  parts.push(w.files ? plural(w.files, "file", "files") : "No changes");
  if (w.openComments) parts.push(plural(w.openComments, "comment", "comments"));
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
        setError(open ? "We could not open the folder picker. Type the path." : null);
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
        <Icon name="plus" />{picking ? "Choosing folder…" : "Add project"}
      </button>
    );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void add(path);
  };
  return (
    <form className="add-form" onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <label>
        Repo folder
        <input autoFocus value={path} placeholder="~/code/my-api" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={!path.trim()}>Add</button>
        <button type="button" disabled={picking} onClick={() => void pick()}>Choose folder</button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
