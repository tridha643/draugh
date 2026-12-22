/** Panels loaded on demand. `useBoardChrome` preloads them and `BoardHud` renders them, so neither imports the other. */
export const loadCommandPalette = () =>
  import("./CommandPalette").then((mod) => ({ default: mod.BoardCommandPalette }));
export const loadSelectionToolbar = () =>
  import("./SelectionToolbar").then((mod) => ({ default: mod.SelectionToolbar }));
export const loadSearchBar = () =>
  import("./SearchBar").then((mod) => ({ default: mod.SearchBar }));
