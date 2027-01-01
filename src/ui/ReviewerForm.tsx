import { useEffect, useState, type FormEvent } from "react";
import type { Choice, Reviewer, ToolId } from "../core/reviewers";
import type { ReviewerList } from "../server/api";
import type { Extra, Extras } from "../server/extras";
import type { LocalServer } from "../server/local-llm";
import { call, messageOf } from "./api";
import { matches, Search } from "./Search";
import { useReview } from "./drafts";

const NONE: Choice = { agent: null, skills: [] };
type Origin = Extra["origin"];
export type Chosen = Record<Origin, Choice>;

/** What the reviewer uses in this project. */
export const chosenOf = (reviewer: Reviewer | null, projectId: string): Chosen => ({ own: reviewer?.own ?? NONE, project: reviewer?.project[projectId] ?? NONE });

interface Props {
  /** Null to add a new one. */
  reviewer: Reviewer | null;
  tools: ReviewerList["tools"];
  projectId: string;
  /** A branch with no worktree has no files of its own to look into. */
  hasFolder: boolean;
  onSaved(): Promise<void>;
  onClose(): void;
}

/** Adds or changes a reviewer: its tool and model, and which of its agents and skills it uses. */
export function ReviewerForm({ reviewer, tools, projectId, hasFolder, onSaved, onClose }: Props) {
  const [tool, setTool] = useState<ToolId>(reviewer?.tool ?? tools.find((t) => t.installed)!.id);
  const [name, setName] = useState(reviewer?.name ?? "");
  const [model, setModel] = useState(reviewer?.model ?? "");
  const [url, setUrl] = useState(reviewer?.url ?? "");
  const [chosen, setChosen] = useState(() => chosenOf(reviewer, projectId));
  const found = useExtras(tool);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const changeTool = (next: ToolId) => {
    setTool(next);
    setModel("");
    setChosen({ own: NONE, project: NONE });
  };
  const act = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await task();
      await onSaved();
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const change = { name, tool, model, url, own: chosen.own, project: { [projectId]: chosen.project } };
    void act(() => (reviewer ? call("PUT", `/reviewers/${reviewer.id}`, change) : call("POST", "/reviewers", { ...change, selected: true })));
  };
  const remove = () => {
    if (confirm(`Delete ${reviewer!.name}? If it is reviewing something, it stops. Its comments are kept.`)) void act(() => call("DELETE", `/reviewers/${reviewer!.id}`));
  };

  const local = tool === "local";
  const toolName = tools.find((t) => t.id === tool)!.name;
  return (
    <form className="reviewer-form" aria-label={reviewer ? `Edit ${reviewer.name}` : "Add reviewer"} onSubmit={save}>
      {error && <p className="error" role="alert">{error}</p>}
      <label>
        Tool
        <select value={tool} onChange={(e) => changeTool(e.target.value as ToolId)}>
          {tools.map((t) => <option key={t.id} value={t.id} disabled={!t.installed}>{t.name}{!t.installed && " (not installed)"}</option>)}
        </select>
      </label>
      <label>
        Name
        <input required value={name} placeholder="Signs its comments" onChange={(e) => setName(e.target.value)} />
      </label>
      {local ? (
        <LocalPicker url={url} model={model} onUrl={setUrl} onModel={setModel} />
      ) : (
        <ModelPicker key={tool} found={found} searchable={tool === "opencode"} standard={`The one ${toolName} uses`} model={model} onChange={setModel} />
      )}
      {local && (
        <p className="note">It has to be compatible with OpenAI, as Ollama and LM Studio are. It only sees the changes, not the rest of the project. {url && `Your code will be sent to ${url}`}</p>
      )}
      <ExtrasPicker found={found} toolName={toolName} hasFolder={hasFolder} chosen={chosen} onChange={setChosen} />
      <div className="actions">
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" onClick={onClose}>Cancel</button>
        {reviewer && <button type="button" className="quiet delete" disabled={busy} onClick={remove}>Delete</button>}
      </div>
    </form>
  );
}

interface FoundExtras {
  /** Null while it looks for them. */
  extras: Extras | null;
  error: string | null;
}

/** The agents and skills that the tool has here. */
export function useExtras(tool: ToolId): FoundExtras {
  const { wt } = useReview();
  const [found, setFound] = useState<FoundExtras>({ extras: null, error: null });
  useEffect(() => {
    let current = true;
    setFound({ extras: null, error: null });
    call<Extras>("GET", `/wt/${wt}/extras?tool=${tool}`).then(
      (extras) => current && setFound({ extras, error: null }),
      (e) => current && setFound({ extras: null, error: messageOf(e) }),
    );
    return () => {
      current = false;
    };
  }, [wt, tool]);
  return found;
}

interface ExtrasProps {
  found: FoundExtras;
  toolName: string;
  hasFolder: boolean;
  chosen: Chosen;
  onChange(chosen: Chosen): void;
}

export function ExtrasPicker({ found: { extras, error }, toolName, hasFolder, chosen, onChange }: ExtrasProps) {
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!extras) return <p className="note"><span className="spinner" aria-hidden /> Looking for its agents and skills…</p>;
  return (
    <>
      <AgentPicker toolName={toolName} extras={extras} chosen={chosen} onChange={onChange} />
      <SkillPicker toolName={toolName} extras={extras} chosen={chosen} onChange={onChange} />
      {!hasFolder && extras.canPickSkills && <p className="note">This branch has no worktree, so what comes with the project cannot be used.</p>}
    </>
  );
}

interface ModelProps {
  found: FoundExtras;
  /** The list can have hundreds: it is better to write a part of the name. */
  searchable: boolean;
  /** What it says when none is chosen. */
  standard: string;
  model: string;
  onChange(model: string): void;
}

const ANOTHER = "\0another";

function ModelPicker({ found: { extras, error }, searchable, standard, model, onChange }: ModelProps) {
  const [writing, setWriting] = useState(false);
  const models = extras?.models ?? [];
  const looking = !extras && !error;
  if (searchable || writing || (!looking && models.length === 0))
    return (
      <div className="picker">
        <label>
          Model
          <input value={model} autoFocus={writing} list="reviewer-models" placeholder={standard} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
          <datalist id="reviewer-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        {writing && <button type="button" className="quiet" onClick={() => setWriting(false)}>Choose from the list</button>}
      </div>
    );
  return (
    <label>
      Model
      <select name="model" value={model} onChange={(e) => (e.target.value === ANOTHER ? setWriting(true) : onChange(e.target.value))}>
        <option value="">{standard}</option>
        {model && !models.includes(model) && <option value={model}>{model}{!looking && " (not in the list)"}</option>}
        {models.map((m) => <option key={m} value={m}>{m}</option>)}
        {!looking && <option value={ANOTHER}>Another…</option>}
      </select>
    </label>
  );
}

/** Time without typing before asking the address for its models. */
const TYPING_MS = 400;

interface LocalProps {
  url: string;
  model: string;
  onUrl(url: string): void;
  onModel(model: string): void;
}

/** The address of a server on this computer and one of its models. Both can be written by hand. */
function LocalPicker({ url, model, onUrl, onModel }: LocalProps) {
  /** Null while it looks for them. */
  const [servers, setServers] = useState<LocalServer[] | null>(null);
  /** Of the address they were asked to. */
  const [found, setFound] = useState<{ url: string; models: string[]; error: string | null } | null>(null);
  const [search, setSearch] = useState(0);

  useEffect(() => {
    let current = true;
    setServers(null);
    call<LocalServer[]>("GET", "/local-servers").then((list) => current && setServers(list), () => current && setServers([]));
    return () => {
      current = false;
    };
  }, [search]);
  useEffect(() => {
    if (servers?.length === 1 && !url) onUrl(servers[0]!.url);
    // Only when the search ends: clearing the address must not fill it again.
  }, [servers]);
  useEffect(() => {
    setFound(null);
    if (!url) return;
    let current = true;
    const timer = setTimeout(() => {
      call<string[]>("GET", `/local-models?url=${encodeURIComponent(url)}`).then(
        (models) => current && setFound({ url, models, error: null }),
        (e) => current && setFound({ url, models: [], error: messageOf(e) }),
      );
    }, TYPING_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [url, search]);

  const models = found?.url === url ? found.models : [];
  return (
    <>
      <div className="picker">
        <label>
          Address
          <input required value={url} placeholder="http://localhost:11434" spellCheck={false} onChange={(e) => onUrl(e.target.value)} />
        </label>
        {servers === null && <p className="note"><span className="spinner" aria-hidden /> Looking for servers on this computer…</p>}
        {servers?.length === 0 && models.length === 0 && <p className="note">No server was found on this computer. Open Ollama or LM Studio and turn on its server, or write another address.</p>}
        <div className="local-servers">
          {servers?.map((s) => (
            <button key={s.url} type="button" aria-pressed={s.url === url} title={s.url} onClick={() => { if (s.url !== url) { onUrl(s.url); onModel(""); } }}>{s.name}</button>
          ))}
          {servers && <button type="button" className="quiet" onClick={() => setSearch(search + 1)}>Search again</button>}
        </div>
      </div>
      <div className="picker">
        <label>
          Model
          {models.length > 0 ? (
            <select required value={model} onChange={(e) => onModel(e.target.value)}>
              <option value="">Choose one</option>
              {model && !models.includes(model) && <option value={model}>{model} (not found)</option>}
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          ) : (
            <input required value={model} placeholder="For example: qwen3-coder" spellCheck={false} onChange={(e) => onModel(e.target.value)} />
          )}
        </label>
        {url && !found && <p className="note"><span className="spinner" aria-hidden /> Looking for its models…</p>}
        {found?.error && <p className="note">We could not list its models, but you can write the name. {found.error}</p>}
        {found && !found.error && models.length === 0 && <p className="note">This server has no models yet. Download one in it and search again.</p>}
      </div>
    </>
  );
}

interface PickerProps {
  toolName: string;
  extras: Extras;
  chosen: Chosen;
  onChange(chosen: Chosen): void;
}

/** With more than this, agents and skills can be searched. */
const MANY = 3;

function AgentPicker({ toolName, extras, chosen, onChange }: PickerProps) {
  const [search, setSearch] = useState("");
  const [viewing, setViewing] = useState(false);
  if (!extras.agents) return <p className="note">{toolName} does not let you choose an agent.</p>;
  const origin: Origin = chosen.project.agent !== null ? "project" : "own";
  const name = chosen[origin].agent;
  const agent = extras.agents.find((a) => a.origin === origin && a.name === name);
  const pick = (value: string) => {
    const [from, ...rest] = value.split(":");
    const picked = rest.join(":");
    onChange({
      own: { ...chosen.own, agent: from === "own" ? picked : from === "project" ? chosen.own.agent : null },
      project: { ...chosen.project, agent: from === "project" ? picked : null },
    });
  };
  const found = search.trim() ? extras.agents.filter((a) => matches(search, `${a.name} ${a.description}`)).sort((a, b) => Number(matches(search, b.name)) - Number(matches(search, a.name))) : null; // first those with that name
  const pickFound = (a: Extra | undefined) => {
    if (!a) return;
    pick(`${a.origin}:${a.name}`);
    setSearch("");
  };
  const group = (from: Origin, label: string, ofPlugin = false) => {
    const list = extras.agents!.filter((a) => a.origin === from && !!a.plugin === ofPlugin);
    return list.length > 0 && <optgroup label={label}>{list.map((a) => <option key={a.name} value={`${from}:${a.name}`}>{a.name}</option>)}</optgroup>;
  };
  return (
    <div className="picker">
      <label>
        Agent
        <select value={name === null ? "" : `${origin}:${name}`} onChange={(e) => pick(e.target.value)}>
          <option value="">None</option>
          {name !== null && !agent && <option value={`${origin}:${name}`}>{name} (not found)</option>}
          {group("own", "Yours")}
          {group("own", "From your plugins", true)}
          {group("project", "From this project")}
        </select>
      </label>
      {extras.agents.length > MANY && <Search label="Search agents" value={search} onChange={setSearch} onEnter={() => pickFound(found?.[0])} />}
      {found && (found.length === 0 ? <p className="note">No agent matches.</p> : (
        <ul className="found" aria-label="Agents found">
          {found.map((a) => (
            <li key={`${a.origin}:${a.name}`}>
              <button type="button" onClick={() => pickFound(a)}>
                <span className="reviewer-name">{a.name}</span>
                {a.origin === "project" && <span className="tag">from this project</span>}
                {a.description && <span className="note">{a.description}</span>}
              </button>
            </li>
          ))}
        </ul>
      ))}
      {agent && (
        <>
          {agent.description && <p className="note">{agent.description}</p>}
          <button type="button" className="quiet" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? "Hide agent" : "View agent"}</button>
          {viewing && <pre>{agent.text || "It has no instructions of its own."}</pre>}
        </>
      )}
      <p className="note">
        {extras.asText
          ? "Agents and skills are the ones of Claude Code. Their instructions are sent with your changes and take room in its context. The server keeps its own model, and cannot use tools."
          : "It brings its instructions and model. Peck sets what it can do: read, but not edit."}
      </p>
    </div>
  );
}

function SkillPicker({ toolName, extras, chosen, onChange }: PickerProps) {
  const [search, setSearch] = useState("");
  const skills = extras.skills ?? [];
  const lost = (["own", "project"] as const).flatMap((origin) =>
    chosen[origin].skills.filter((name) => !skills.some((s) => s.origin === origin && s.name === name)).map((name) => ({ name, origin })),
  );
  const toggle = (origin: Origin, name: string, on: boolean) => {
    const others = chosen[origin].skills.filter((s) => s !== name);
    onChange({ ...chosen, [origin]: { ...chosen[origin], skills: on ? [...others, name] : others } });
  };
  const picked = chosen.own.skills.length + chosen.project.skills.length;
  const box = (origin: Origin, name: string) =>
    extras.canPickSkills && <input type="checkbox" checked={chosen[origin].skills.includes(name)} onChange={(e) => toggle(origin, name, e.target.checked)} />;
  return (
    <fieldset className="picker">
      <legend>Skills</legend>
      {!extras.canPickSkills && <p className="note">{toolName} decides which ones to use.</p>}
      {skills.length + lost.length === 0 && <p className="note">{toolName} has none.</p>}
      {skills.length > MANY && (
        <div className="skill-search">
          <Search label="Search skills" value={search} onChange={setSearch} />
          {picked > 0 && <span className="note">{picked} chosen</span>}
        </div>
      )}
      {search.trim() && !skills.some((s) => matches(search, `${s.name} ${s.description}`)) && <p className="note">No skill matches.</p>}
      <ul>
        {extras.canPickSkills && lost.map(({ name, origin }) => (
          <li key={`lost:${origin}:${name}`} className="skill">
            <label>{box(origin, name)}<span className="reviewer-name">{name}</span></label>
            <span className="tag changed">not found</span>
          </li>
        ))}
        {skills.filter((s) => matches(search, `${s.name} ${s.description}`)).map((s) => <SkillRow key={s.path ?? `${s.origin}:${s.name}`} skill={s} box={box(s.origin, s.name)} />)}
      </ul>
    </fieldset>
  );
}

function SkillRow({ skill, box }: { skill: Extra; box: React.ReactNode }) {
  const [viewing, setViewing] = useState(false);
  return (
    <li className="skill">
      <label title={skill.description}>{box}<span className="reviewer-name">{skill.name}</span></label>
      {skill.origin === "project" && <span className="tag">from this project</span>}
      {skill.plugin && <span className="tag">from a plugin</span>}
      <button type="button" className="quiet" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? "Hide" : "View"}</button>
      {skill.description && <p className="note">{skill.description}</p>}
      {viewing && <pre>{skill.text}</pre>}
    </li>
  );
}
