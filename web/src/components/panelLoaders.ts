export const loadCommandPalette = () =>
  import("./CommandPalette").then((mod) => ({ default: mod.BoardCommandPalette }));
export const loadSelectionToolbar = () =>
  import("./activeToolbar").then((mod) => ({ default: mod.ActiveToolbar }));
export const loadSearchBar = () =>
  import("./SearchBar").then((mod) => ({ default: mod.SearchBar }));
export const loadThemePicker = () => import("./ThemePicker").then((m) => ({ default: m.ThemePicker }));
