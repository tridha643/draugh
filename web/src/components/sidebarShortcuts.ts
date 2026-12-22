import { MOD_KEY } from "../hooks/shortcutLabels";

const APPLE = MOD_KEY === "⌘";
const shortcutHint = (modifier: string, key: string): string => (APPLE ? `${modifier}${key}` : `${modifier === "⌘" ? "Ctrl" : "Alt"}+${key}`);
export const SIDEBAR_TOGGLE_HINT = shortcutHint("⌘", "B");
export const NEW_BOARD_HINT = shortcutHint("⌥", "N");
export const SIDEBAR_TOGGLE_LABEL = `Toggle sidebar (${SIDEBAR_TOGGLE_HINT})`;
