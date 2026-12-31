import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { DEFAULT_PREFS, type Prefs } from "../core/prefs";
import type { ProjectSummary, ReviewState } from "../server/api";
import { ApiError, call, messageOf, readLaunchParams, rememberWorktree, usePolling } from "./api";
import { DiffList, type DiffListHandle } from "./DiffList";
import { DraftStore, ReviewContext } from "./drafts";
import { FileList } from "./FileList";
import { Overview } from "./Overview";
import { Resizer } from "./Resizer";
import { branchName, Sidebar } from "./Sidebar";

const launchedWith = readLaunchParams();

window.addEventListener("pagehide", DraftStore.flushAll);
window.addEventListener("beforeunload", (e) => {
  if (DraftStore.hasFailed()) e.preventDefault(); // there is text that could not be saved
});

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [selected, setSelected] = useState(launchedWith);
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [problem, setProblem] = useState<ApiError | null>(null);

  const loadProjects = useCallback(async () => {
    try {
      const list = await call<ProjectSummary[]>("GET", "/projects");
      setProjects(list);
      setProblem(null);
      setSelected((current) => current ?? firstWorktree(list));
    } catch (e) {
      if (e instanceof ApiError) setProblem(e);
    }
  }, []);
  usePolling(loadProjects, 5_000);

  useEffect(() => {
    call<Prefs>("GET", "/prefs").then(setPrefs, () => {});
  }, []);

  const select = (wt: string | null) => {
    setSelected(wt);
    rememberWorktree(wt);
  };
  const changePrefs = (change: Partial<Prefs>, save = true) => {
    setPrefs((old) => ({ ...old, ...change }));
    if (save) call("PUT", "/prefs", change).catch(() => {});
  };

  if (problem?.status === 401)
    return (
      <main className="blank">
        <h1>Review local</h1>
        <p>Abrí la app con el comando <code>review</code> desde tu terminal.</p>
      </main>
    );

  return (
    <div className="app" style={{ "--sidebar": `${prefs.sidebarWidth}px`, "--files": `${prefs.filesWidth}px` } as CSSProperties}>
      {problem && <p className="banner" role="alert">{problem.message}</p>}
      <Sidebar projects={projects ?? []} selected={selected} onSelect={select} onChanged={loadProjects} />
      <Resizer
        label="Ancho de proyectos"
        width={prefs.sidebarWidth}
        initial={DEFAULT_PREFS.sidebarWidth}
        onResize={(sidebarWidth) => changePrefs({ sidebarWidth }, false)}
        onDone={(sidebarWidth) => changePrefs({ sidebarWidth })}
      />
      {selected ? (
        <ReviewScreen key={selected} wt={selected} prefs={prefs} onPrefs={changePrefs} onMoved={select} onChanged={loadProjects} />
      ) : (
        projects && (
          <main className="blank">
            <h1>Agregá tu primer proyecto</h1>
            <p>Usá "Agregar proyecto", o corré <code>review</code> dentro de cualquier repo.</p>
          </main>
        )
      )}
    </div>
  );
}

function firstWorktree(projects: ProjectSummary[]): string | null {
  const all = projects.flatMap((p) => p.worktrees).filter((w) => !w.error);
  return (all.find((w) => w.files > 0) ?? all[0])?.id ?? null;
}

interface ScreenProps {
  wt: string;
  prefs: Prefs;
  onPrefs(change: Partial<Prefs>, save?: boolean): void;
  /** The branch being shown got a worktree. */
  onMoved(wt: string): void;
  onChanged(): void;
}

function ReviewScreen({ wt, prefs, onPrefs, onMoved, onChanged }: ScreenProps) {
  const { view } = prefs;
  const [state, setState] = useState<ReviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const list = useRef<DiffListHandle>(null);
  const version = useRef<string | null>(null);
  const [tab, setTab] = useState<"files" | "overview">("files");
  /** Belongs to the branch being shown: it is replaced when the worktree switches to another. */
  const [drafts, setDrafts] = useState<DraftStore | null>(null);

  const reload = useCallback(async () => {
    try {
      const next = await call<ReviewState>("GET", `/wt/${wt}`);
      version.current = next.version;
      setState(next);
      setDrafts(DraftStore.for(wt, next.reviewKey, next.drafts));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
      throw e;
    }
  }, [wt]);

  usePolling(async () => {
    try {
      const current = await call<{ version: string }>("GET", `/wt/${wt}/version`);
      if (current.version !== version.current) await reload();
      else setError(null);
      drafts?.retry();
    } catch (e) {
      setError(messageOf(e));
    }
  }, 1_500);

  useEffect(() => () => drafts?.flush(), [drafts]);

  const actual = state?.worktree.id;
  useEffect(() => {
    if (actual && actual !== wt) onMoved(actual);
  }, [actual]);

  const review = useMemo(() => drafts && { wt, drafts, reload, onChanged }, [wt, drafts, reload, onChanged]);

  if (!state || !review) return <main className="blank">{error ? <p role="alert">{error}</p> : <p>Cargando…</p>}</main>;

  const changeBase = async (ref: string | null) => {
    await call("PUT", `/wt/${wt}/base`, { ref }).then(reload).catch((e) => setError(messageOf(e)));
  };
  const automatic = state.chosenBase === null || state.baseError ? (state.base.ref ?? "todo el repo") : null;

  const open = state.comments.filter((c) => c.status === "open").length;
  const goToThread = (path: string, id: string | null) => {
    flushSync(() => setTab("files")); // the list has to be visible to scroll
    list.current?.jumpToThread(path, id);
  };

  return (
    <ReviewContext value={review}>
    <main className="review" key={state.reviewKey}>
      <header className="topbar">
        <div className="title">
          <h1>{branchName(state.worktree)}</h1>
          {state.worktree.kind === "branch" ? (
            <span className="path">Rama sin worktree: se ven solo sus commits</span>
          ) : (
            <span className="path" title={state.worktree.path}>{state.worktree.path}</span>
          )}
        </div>
        <div className="segmented" role="tablist" aria-label="Secciones de la review">
          <button role="tab" aria-selected={tab === "files"} onClick={() => setTab("files")}>Archivos ({state.files.length})</button>
          <button role="tab" aria-selected={tab === "overview"} onClick={() => setTab("overview")}>
            Overview{open > 0 && ` (${open} ${open === 1 ? "abierto" : "abiertos"})`}
          </button>
        </div>
        <label className="base">
          Comparar contra
          <select value={state.baseError ? "" : (state.chosenBase ?? "")} onChange={(e) => void changeBase(e.target.value || null)}>
            <option value="">Automática{automatic && ` (${automatic})`}</option>
            {state.branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="Vista del diff">
          <button aria-pressed={view === "unified"} onClick={() => onPrefs({ view: "unified" })}>Unificado</button>
          <button aria-pressed={view === "split"} onClick={() => onPrefs({ view: "split" })}>Lado a lado</button>
        </div>
      </header>
      {(error ?? state.baseError) && (
        <p className="banner" role="alert">{error ?? `${state.baseError} Usamos la automática.`}</p>
      )}
      <div className="panel" role="tabpanel" aria-label="Archivos" hidden={tab !== "files"}>
        {state.files.length === 0 ? (
          <div className="blank">
            <h2>No hay cambios</h2>
            <p>Esta rama está igual que {state.base.ref ?? "el repo vacío"}. Cuando edites o commitees algo, aparece acá.</p>
          </div>
        ) : (
          <div className="files-pane">
            <FileList files={state.files} viewed={state.viewed} active={active} onPick={(path) => list.current?.jumpTo(path)} />
            <Resizer
              label="Ancho de archivos"
              width={prefs.filesWidth}
              initial={DEFAULT_PREFS.filesWidth}
              onResize={(filesWidth) => onPrefs({ filesWidth }, false)}
              onDone={(filesWidth) => onPrefs({ filesWidth })}
            />
            <DiffList ref={list} wt={wt} state={state} view={view} onActive={setActive} />
          </div>
        )}
      </div>
      <div className="panel" role="tabpanel" aria-label="Overview" hidden={tab !== "overview"}>
        <Overview state={state} onGo={goToThread} />
      </div>
    </main>
    </ReviewContext>
  );
}
