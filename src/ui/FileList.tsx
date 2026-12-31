import { useEffect, useRef, useState } from "react";
import type { ChangedFile, FileStatus } from "../core/diff";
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
  active: string | null;
  collapsed: boolean;
  onToggle(): void;
  onPick(path: string): void;
}

export function FileList({ files, viewed, active, collapsed, onToggle, onPick }: Props) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [active, collapsed]);
  const total = files.reduce((sum, f) => ({ add: sum.add + f.additions, del: sum.del + f.deletions }), { add: 0, del: 0 });

  const read = new Set(viewed);
  const [search, setSearch] = useState("");
  const shown = files.filter((f) => matches(search, `${f.path} ${f.oldPath ?? ""}`));

  return (
    <nav className="file-list" aria-label="Changed files">
      <PanelHead name="Files" collapsed={collapsed} onToggle={onToggle}>
        <Search label="Search files" value={search} onChange={setSearch} onEnter={() => shown[0] && onPick(shown[0].path)} />
      </PanelHead>
      {!collapsed && <div className="file-scroll">
      <p className="summary">
        {plural(files.length, "file", "files")} <Stats add={total.add} del={total.del} />
        <span className="progress">{viewed.length} of {files.length} read</span>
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
            {read.has(f.path) && <span className="check" role="img" aria-label="Read">✓</span>}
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
