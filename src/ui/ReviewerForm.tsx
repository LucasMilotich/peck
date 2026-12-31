import { useEffect, useState, type FormEvent } from "react";
import type { Choice, Reviewer, ToolId } from "../core/reviewers";
import type { ReviewerList } from "../server/api";
import type { Extra, Extras } from "../server/extras";
import { call, messageOf } from "./api";
import { useReview } from "./drafts";

const NONE: Choice = { agent: null, skills: [] };
type Origin = Extra["origin"];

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
  const { wt } = useReview();
  const [tool, setTool] = useState<ToolId>(reviewer?.tool ?? tools.find((t) => t.installed)!.id);
  const [name, setName] = useState(reviewer?.name ?? "");
  const [model, setModel] = useState(reviewer?.model ?? "");
  const [url, setUrl] = useState(reviewer?.url ?? "");
  const [chosen, setChosen] = useState<Record<Origin, Choice>>({ own: reviewer?.own ?? NONE, project: reviewer?.project[projectId] ?? NONE });
  const [extras, setExtras] = useState<Extras | null>(null);
  const [extrasError, setExtrasError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    setExtras(null);
    setExtrasError(null);
    call<Extras>("GET", `/wt/${wt}/extras?tool=${tool}`).then(
      (found) => current && setExtras(found),
      (e) => current && setExtrasError(messageOf(e)),
    );
    return () => {
      current = false;
    };
  }, [wt, tool]);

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
      {local && (
        <label>
          Address
          <input required value={url} placeholder="http://localhost:11434" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        </label>
      )}
      <label>
        Model
        <input required={local} value={model} list="reviewer-models" placeholder={local ? "For example: qwen3-coder" : `The one ${toolName} uses`} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
        <datalist id="reviewer-models">{extras?.models.map((m) => <option key={m} value={m} />)}</datalist>
      </label>
      {local ? (
        <p className="note">It has to be compatible with OpenAI, as Ollama and LM Studio are. It only sees the changes, not the rest of the project. {url && `Your code will be sent to ${url}`}</p>
      ) : (
        <>
          {extrasError && <p className="error" role="alert">{extrasError}</p>}
          {!extras && !extrasError && <p className="note"><span className="spinner" aria-hidden /> Looking for its agents and skills…</p>}
          {extras && <AgentPicker toolName={toolName} extras={extras} chosen={chosen} onChange={setChosen} />}
          {extras && <SkillPicker toolName={toolName} extras={extras} chosen={chosen} onChange={setChosen} />}
          {extras && !hasFolder && extras.canPickSkills && <p className="note">This branch has no worktree, so what comes with the project cannot be used.</p>}
        </>
      )}
      <div className="actions">
        <button className="primary" disabled={busy}>Save</button>
        <button type="button" onClick={onClose}>Cancel</button>
        {reviewer && <button type="button" className="quiet delete" disabled={busy} onClick={remove}>Delete</button>}
      </div>
    </form>
  );
}

interface PickerProps {
  toolName: string;
  extras: Extras;
  chosen: Record<Origin, Choice>;
  onChange(chosen: Record<Origin, Choice>): void;
}

function AgentPicker({ toolName, extras, chosen, onChange }: PickerProps) {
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
  const group = (from: Origin, label: string) => {
    const list = extras.agents!.filter((a) => a.origin === from);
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
          {group("project", "From this project")}
        </select>
      </label>
      {agent && (
        <>
          {agent.description && <p className="note">{agent.description}</p>}
          <button type="button" className="quiet" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? "Hide agent" : "View agent"}</button>
          {viewing && <pre>{agent.text || "It has no instructions of its own."}</pre>}
        </>
      )}
      <p className="note">It brings its instructions and model. Peck sets what it can do: read, but not edit.</p>
    </div>
  );
}

function SkillPicker({ toolName, extras, chosen, onChange }: PickerProps) {
  const skills = extras.skills ?? [];
  const lost = (["own", "project"] as const).flatMap((origin) =>
    chosen[origin].skills.filter((name) => !skills.some((s) => s.origin === origin && s.name === name)).map((name) => ({ name, origin })),
  );
  const toggle = (origin: Origin, name: string, on: boolean) => {
    const others = chosen[origin].skills.filter((s) => s !== name);
    onChange({ ...chosen, [origin]: { ...chosen[origin], skills: on ? [...others, name] : others } });
  };
  const box = (origin: Origin, name: string) =>
    extras.canPickSkills && <input type="checkbox" checked={chosen[origin].skills.includes(name)} onChange={(e) => toggle(origin, name, e.target.checked)} />;
  return (
    <fieldset className="picker">
      <legend>Skills</legend>
      {!extras.canPickSkills && <p className="note">{toolName} decides which ones to use.</p>}
      {skills.length + lost.length === 0 && <p className="note">{toolName} has none.</p>}
      <ul>
        {extras.canPickSkills && lost.map(({ name, origin }) => (
          <li key={`lost:${origin}:${name}`} className="skill">
            <label>{box(origin, name)}<span className="reviewer-name">{name}</span></label>
            <span className="tag changed">not found</span>
          </li>
        ))}
        {skills.map((s) => <SkillRow key={s.path ?? `${s.origin}:${s.name}`} skill={s} box={box(s.origin, s.name)} />)}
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
      <button type="button" className="quiet" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? "Hide" : "View"}</button>
      {skill.description && <p className="note">{skill.description}</p>}
      {viewing && <pre>{skill.text}</pre>}
    </li>
  );
}
