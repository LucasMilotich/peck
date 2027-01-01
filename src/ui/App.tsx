import logo from "../../assets/icon.svg";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { DEFAULT_PREFS, type Prefs } from "../core/prefs";
import type { ProjectSummary, ReviewState } from "../server/api";
import { AiPanel, aiStatus } from "./AiPanel";
import { ApiError, call, messageOf, readLaunchParams, rememberWorktree, usePolling } from "./api";
import { DiffList, type DiffListHandle } from "./DiffList";
import { DraftStore, ReviewContext } from "./drafts";
import { FileList } from "./FileList";
import { Icon } from "./Icon";
import { Overview } from "./Overview";
import { Resizer } from "./Resizer";
import { branchName, Sidebar } from "./Sidebar";

const launchedWith = readLaunchParams();
/** Width of a minimized panel. */
const STRIP = 36;
/** The least that the diff and the AI review need, side by side. */
const MIN_DIFF = 360;
const MIN_AI = 240;

// The window of the app was asked to show another worktree.
window.addEventListener("hashchange", () => location.reload());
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
        <img src={logo} alt="" width={96} />
        <h1>Peck</h1>
        <p>Open the app with the <code>review</code> command from your terminal.</p>
      </main>
    );

  return (
    <div className="app" style={{ "--sidebar": `${prefs.sidebarCollapsed ? STRIP : prefs.sidebarWidth}px`, "--files": `${prefs.filesCollapsed ? STRIP : prefs.filesWidth}px` } as CSSProperties}>
      {problem && <p className="banner" role="alert">{problem.message}</p>}
      <Sidebar
        projects={projects ?? []}
        selected={selected}
        collapsed={prefs.sidebarCollapsed}
        onToggle={() => changePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })}
        onSelect={select}
        onChanged={loadProjects}
      />
      {!prefs.sidebarCollapsed && <Resizer
        label="Projects width"
        width={prefs.sidebarWidth}
        initial={DEFAULT_PREFS.sidebarWidth}
        onResize={(sidebarWidth) => changePrefs({ sidebarWidth }, false)}
        onDone={(sidebarWidth) => changePrefs({ sidebarWidth })}
      />}
      {selected ? (
        <ReviewScreen key={selected} wt={selected} prefs={prefs} onPrefs={changePrefs} onMoved={select} onChanged={loadProjects} />
      ) : (
        projects && (
          <main className="blank">
            <h1>Add your first project</h1>
            <p>Use "Add project", or run <code>review</code> inside any repo.</p>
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
  const [focus, setFocus] = useState("");
  /** Whose comments the overview shows. Null for all of them. */
  const [writer, setWriter] = useState<string | null>(null);
  const windowWidth = useWindowWidth();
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

  useEffect(() => setWriter(null), [state?.reviewKey]);

  const review = useMemo(() => drafts && { wt, drafts, reload, onChanged }, [wt, drafts, reload, onChanged]);

  if (!state || !review) return <main className="blank">{error ? <p role="alert">{error}</p> : <p>Loading…</p>}</main>;

  const changeBase = async (ref: string | null) => {
    await call("PUT", `/wt/${wt}/base`, { ref }).then(reload).catch((e) => setError(messageOf(e)));
  };
  const automatic = state.chosenBase === null || state.baseError ? (state.base.ref ?? "the whole repo") : null;

  const room = windowWidth - (prefs.sidebarCollapsed ? STRIP : prefs.sidebarWidth) - (prefs.filesCollapsed ? STRIP : prefs.filesWidth) - MIN_DIFF;
  const aiSide = room < MIN_AI ? "bottom" : prefs.aiSide;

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
            <span className="path">Branch with no worktree: only its commits are shown</span>
          ) : (
            <span className="path" title={state.worktree.path}>{state.worktree.path}</span>
          )}
        </div>
        {state.worktree.kind === "worktree" && (
          <button title="Open a terminal in this folder" onClick={() => void call("POST", `/wt/${wt}/terminal`).catch((e) => alert(messageOf(e)))}><Icon name="terminal" />Terminal</button>
        )}
        <button className="ai-toggle" aria-expanded={prefs.aiOpen} title="Ask one or more AIs to review these changes" onClick={() => onPrefs({ aiOpen: !prefs.aiOpen })}>
          <Icon name="sparkle" />AI review{!prefs.aiOpen && aiStatus(state.ai)}
        </button>
      </header>
      <div className="toolbar">
      <div className="toolbar-row">
        <div className="tabs" role="tablist" aria-label="Review sections">
          <button role="tab" aria-selected={tab === "files"} onClick={() => setTab("files")}>Files <span className="count">{state.files.length}</span></button>
          <button role="tab" aria-selected={tab === "overview"} onClick={() => setTab("overview")}>
            Overview{open > 0 && <> <span className="count">{open} open</span></>}
          </button>
        </div>
        <label className="base">
          <span className="base-label">Compare against</span>
          <select title="What your changes are compared against" value={state.baseError ? "" : (state.chosenBase ?? "")} onChange={(e) => void changeBase(e.target.value || null)}>
            <option value="">Automatic{automatic && ` (${automatic})`}</option>
            {state.branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>
        {tab === "files" && <div className="segmented" role="group" aria-label="Diff view">
          <button aria-pressed={view === "unified"} onClick={() => onPrefs({ view: "unified" })}>Unified</button>
          <button aria-pressed={view === "split"} onClick={() => onPrefs({ view: "split" })}>Side by side</button>
        </div>}
      </div>
      </div>
      {(error ?? state.baseError) && (
        <p className="banner" role="alert">{error ?? `${state.baseError} Using the automatic one.`}</p>
      )}
      <div className="workspace" data-ai={aiSide}>
      <div className="panel" role="tabpanel" aria-label="Files" hidden={tab !== "files"}>
        {state.files.length === 0 ? (
          <div className="blank">
            <h2>No changes</h2>
            <p>This branch is the same as {state.base.ref ?? "the empty repo"}. When you edit or commit something, it shows up here.</p>
          </div>
        ) : (
          <div className="files-pane">
            <FileList
              files={state.files}
              viewed={state.viewed}
              comments={state.comments}
              active={active}
              collapsed={prefs.filesCollapsed}
              onToggle={() => onPrefs({ filesCollapsed: !prefs.filesCollapsed })}
              onPick={(path) => list.current?.jumpTo(path)}
            />
            {!prefs.filesCollapsed && <Resizer
              label="Files width"
              width={prefs.filesWidth}
              initial={DEFAULT_PREFS.filesWidth}
              onResize={(filesWidth) => onPrefs({ filesWidth }, false)}
              onDone={(filesWidth) => onPrefs({ filesWidth })}
            />}
            <DiffList ref={list} wt={wt} state={state} view={view} onActive={setActive} />
          </div>
        )}
      </div>
      <div className="panel" role="tabpanel" aria-label="Overview" hidden={tab !== "overview"}>
        <Overview state={state} writer={writer} onWriter={setWriter} onGo={goToThread} />
      </div>
      {prefs.aiOpen && <AiPanel state={state} prefs={prefs} side={aiSide} room={room} focus={focus} onFocus={setFocus} onPrefs={onPrefs} onSee={(name) => { setWriter(name); setTab("overview"); }} />}
      </div>
    </main>
    </ReviewContext>
  );
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(innerWidth);
  useEffect(() => {
    const update = () => setWidth(innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}
