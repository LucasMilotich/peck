export interface Prefs {
  view: "unified" | "split";
  sidebarWidth: number;
  filesWidth: number;
  sidebarCollapsed: boolean;
  filesCollapsed: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  view: "unified",
  sidebarWidth: 250,
  filesWidth: 240,
  sidebarCollapsed: false,
  filesCollapsed: false,
};
