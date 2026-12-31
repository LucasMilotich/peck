import type { ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  /** Name of the panel, as in "Projects". */
  name: string;
  collapsed: boolean;
  onToggle(): void;
  children: ReactNode;
}

/** Top of a side panel, with the button that minimizes it to a strip. */
export function PanelHead({ name, collapsed, onToggle, children }: Props) {
  const action = `${collapsed ? "Show" : "Minimize"} ${name.toLowerCase()}`;
  return (
    <div className="panel-head" data-collapsed={collapsed}>
      {!collapsed && children}
      <button className="quiet toggle" aria-expanded={!collapsed} aria-label={action} title={action} onClick={onToggle}>
        <Icon name={collapsed ? "expand" : "minimize"} />
        {collapsed && <span className="strip-label">{name}</span>}
      </button>
    </div>
  );
}
