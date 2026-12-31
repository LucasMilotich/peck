export interface Prefs {
  view: "unified" | "split";
  sidebarWidth: number;
  filesWidth: number;
  sidebarCollapsed: boolean;
  filesCollapsed: boolean;
  aiOpen: boolean;
  aiSide: "right" | "bottom";
  /** Of the AI review, when it is at the right. */
  aiWidth: number;
  /** The same, when it is at the bottom. */
  aiHeight: number;
}

export const DEFAULT_PREFS: Prefs = {
  view: "unified",
  sidebarWidth: 250,
  filesWidth: 240,
  sidebarCollapsed: false,
  filesCollapsed: false,
  aiOpen: false,
  aiSide: "right",
  aiWidth: 340,
  aiHeight: 280,
};
