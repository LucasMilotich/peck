export interface Prefs {
  view: "unified" | "split";
  sidebarWidth: number;
  filesWidth: number;
}

export const DEFAULT_PREFS: Prefs = { view: "unified", sidebarWidth: 250, filesWidth: 240 };
