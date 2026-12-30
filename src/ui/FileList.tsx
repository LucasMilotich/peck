import { useEffect, useRef } from "react";
import type { ChangedFile, FileStatus } from "../core/diff";
import { plural } from "./Sidebar";

const LETTER: Record<FileStatus, [string, string]> = {
  added: ["A", "Nuevo"],
  modified: ["M", "Modificado"],
  deleted: ["D", "Borrado"],
  renamed: ["R", "Renombrado"],
};

interface Props {
  files: ChangedFile[];
  active: string | null;
  onPick(path: string): void;
}

export function FileList({ files, active, onPick }: Props) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const total = files.reduce((sum, f) => ({ add: sum.add + f.additions, del: sum.del + f.deletions }), { add: 0, del: 0 });

  return (
    <nav className="file-list" aria-label="Archivos cambiados">
      <p className="summary">
        {plural(files.length, "archivo", "archivos")} <Stats add={total.add} del={total.del} />
      </p>
      {files.map((f) => {
        const slash = f.path.lastIndexOf("/") + 1;
        const [letter, label] = LETTER[f.status];
        return (
          <button key={f.path} ref={f.path === active ? current : null} aria-current={f.path === active} title={f.path} onClick={() => onPick(f.path)}>
            <span className={`status ${f.status}`} title={label}>{letter}</span>
            <span className="name">
              {f.path.slice(slash)}
              {slash > 0 && <span className="dir">{f.path.slice(0, slash - 1)}</span>}
            </span>
          </button>
        );
      })}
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
