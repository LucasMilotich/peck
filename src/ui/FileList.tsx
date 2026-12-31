import { useEffect, useRef, useState } from "react";
import type { ChangedFile, FileStatus } from "../core/diff";
import type { LocatedComment } from "../core/reviews";
import { Icon } from "./Icon";
import { PanelHead } from "./PanelHead";
import { matches, Search } from "./Search";
import { plural } from "./Sidebar";

const LETTER: Record<FileStatus, [string, string]> = {
  added: ["A", "New"],
  modified: ["M", "Modified"],
  deleted: ["D", "Deleted"],
  renamed: ["R", "Renamed"],
};

interface Props {
  files: ChangedFile[];
  viewed: string[];
  comments: LocatedComment[];
  active: string | null;
  collapsed: boolean;
  onToggle(): void;
  onPick(path: string): void;
}

export function FileList({ files, viewed, comments, active, collapsed, onToggle, onPick }: Props) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [active, collapsed]);
  const total = files.reduce((sum, f) => ({ add: sum.add + f.additions, del: sum.del + f.deletions }), { add: 0, del: 0 });

  const read = new Set(viewed);
  const open = new Map<string, number>();
  for (const c of comments) if (c.status === "open" && !c.outdated) open.set(c.path, (open.get(c.path) ?? 0) + 1);
  const [search, setSearch] = useState("");
  const shown = files.filter((f) => matches(search, `${f.path} ${f.oldPath ?? ""}`));

  return (
    <nav className="file-list" aria-label="Changed files">
      <PanelHead name="Files" collapsed={collapsed} onToggle={onToggle}>
        <Search label="Search files" value={search} onChange={setSearch} onEnter={() => shown[0] && onPick(shown[0].path)} />
      </PanelHead>
      {!collapsed && <div className="file-scroll">
      <p className="summary">
        <span className="progress">{viewed.length} of {files.length} read</span>
        <Stats add={total.add} del={total.del} />
        <span className="meter" aria-hidden><span style={{ width: `${(100 * viewed.length) / Math.max(1, files.length)}%` }} /></span>
      </p>
      {shown.length === 0 && <p className="note no-match">No file matches.</p>}
      {shown.map((f) => {
        const slash = f.path.lastIndexOf("/") + 1;
        const [letter, label] = LETTER[f.status];
        return (
          <button key={f.path} data-read={read.has(f.path)} ref={f.path === active ? current : null} aria-current={f.path === active} title={f.path} onClick={() => onPick(f.path)}>
            <span className={`status ${f.status}`} title={label}>{letter}</span>
            <span className="name">
              {f.path.slice(slash)}
              {slash > 0 && <span className="dir">{f.path.slice(0, slash - 1)}</span>}
            </span>
            {open.has(f.path) && <span className="count" role="img" aria-label={plural(open.get(f.path)!, "open comment", "open comments")} title={plural(open.get(f.path)!, "open comment", "open comments")}><Icon name="comment" />{open.get(f.path)}</span>}
            {read.has(f.path) && <span className="check" role="img" aria-label="Read"><Icon name="check" /></span>}
          </button>
        );
      })}
      </div>}
    </nav>
  );
}

export function Stats({ add, del }: { add: number; del: number }) {
  return (
    <span className="stats">
      <span className="plus">+{add}</span> <span className="minus">−{del}</span>
    </span>
  );
}
