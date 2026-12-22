import { pcKey } from "./shortcuts";

/** One row of the shortcut sheet: what it does and the keys that do it (alternatives are separate entries). */
export interface ShortcutRow {
  readonly label: string;
  /** Each entry is one way to trigger it; `Mod` stands for ⌘ on Apple keyboards and Ctrl elsewhere. */
  readonly keys: readonly string[];
  /** The keys off Apple keyboards, where they differ by more than `Mod`. */
  readonly pcKeys?: readonly string[];
}

export interface ShortcutSection {
  readonly title: "Canvas" | "Tools" | "Selection" | "Review" | "Views" | "Sidebar";
  readonly rows: readonly ShortcutRow[];
}

/** Every keyboard shortcut the board answers to, grouped the way the `?` sheet shows them. */
export const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  {
    title: "Canvas",
    rows: [
      { label: "Pan", keys: ["Space drag", "Scroll"] },
      { label: "Zoom", keys: ["Mod Scroll", "Pinch"] },
      { label: "Zoom in / out", keys: ["Mod +", "Mod −"] },
      { label: "Reset zoom to 100%", keys: ["Mod 0"] },
      { label: "Fit the whole board", keys: ["⇧ 1"] },
      { label: "Undo / redo", keys: ["Mod Z", "Mod ⇧ Z"] },
    ],
  },
  {
    title: "Tools",
    rows: [
      { label: "Select", keys: ["V", "1"] },
      { label: "Hand", keys: ["H"] },
      { label: "Pen (hold still to snap)", keys: ["P", "7"] },
      { label: "Highlighter", keys: ["M"] },
      { label: "Arrow", keys: ["A", "5"] },
      { label: "Line", keys: ["L", "6"] },
      { label: "Sticky note", keys: ["N"] },
      { label: "Rectangle", keys: ["R", "2"] },
      { label: "Diamond", keys: ["D", "3"] },
      { label: "Oval", keys: ["O", "4"] },
      { label: "Text", keys: ["T", "8"] },
      { label: "Frame", keys: ["F"] },
      { label: "Erase", keys: ["E", "0"] },
      { label: "Draw to shape", keys: ["⇧ X"] },
      { label: "Laser pointer", keys: ["K"] },
      { label: "Bucket fill", keys: ["B"] },
      { label: "Insert image", keys: ["9"] },
      { label: "Keep tool active", keys: ["Q"] },
    ],
  },
  {
    title: "Selection",
    rows: [
      { label: "Select an area", keys: ["Drag", "⇧ drag"] },
      { label: "Copy / paste selection", keys: ["Mod C", "Mod V"] },
      { label: "Select everything", keys: ["Mod A"] },
      { label: "Clear selection", keys: ["Esc"] },
      { label: "Delete", keys: ["⌫", "Del"] },
      { label: "Add a line point", keys: ["Alt drag"] },
      { label: "Duplicate shapes", keys: ["Mod D"] },
      { label: "Group shapes", keys: ["Mod G"] },
      { label: "Ungroup shapes", keys: ["Mod ⇧ G"] },
      { label: "Lock or unlock shapes and frames", keys: ["Mod ⇧ L"] },
      { label: "Nudge shapes (×10 with Shift)", keys: ["← ↑ ↓ →"] },
      { label: "Nudge cards", keys: ["⇧ ← ↑ ↓ →"] },
      { label: "Send shape backward / forward", keys: ["[", "]"] },
      { label: "Tidy cards into a tree", keys: ["⇧ L"] },
    ],
  },
  {
    title: "Review",
    rows: [
      { label: "Step to the next card or frame", keys: ["← ↑ ↓ →"] },
      { label: "Open the selected card", keys: ["Enter"] },
      { label: "Previous / next card in Deep Dive", keys: ["←", "→"] },
      { label: "Parent / first child in Deep Dive", keys: ["↑", "↓"] },
      { label: "Close Deep Dive", keys: ["Esc"] },
      { label: "Find a card", keys: ["/"] },
    ],
  },
  {
    title: "Views",
    rows: [
      { label: "Quick switcher", keys: ["Mod K"] },
      { label: "Keyboard shortcuts", keys: ["?"] },
      { label: "Activity", keys: ["Mod ⇧ H"] },
      { label: "Show or hide the sidebar", keys: ["Mod B"] },
      { label: "Previous / next board", keys: ["⌘ ⌥ ↑", "⌘ ⌥ ↓"], pcKeys: ["Alt [", "Alt ]"] },
    ],
  },
  {
    title: "Sidebar",
    rows: [
      { label: "Jump to board 1–9", keys: ["⌥ 1–9"], pcKeys: ["Alt 1–9"] },
      { label: "New board in this project", keys: ["⌥ N"], pcKeys: ["Alt N"] },
      { label: "Move between rows", keys: ["↑", "↓"] },
      { label: "Collapse / expand a project", keys: ["←", "→"] },
      { label: "Open the focused board", keys: ["Enter", "Space"] },
      { label: "Rename the focused row", keys: ["F2"] },
      { label: "Back to the canvas", keys: ["Esc"] },
    ],
  },
];

/** One way to trigger a row, as the key caps to draw, for the platform's keyboard. */
export function rowCombos(row: ShortcutRow, apple: boolean): string[][] {
  const keys = apple ? row.keys : (row.pcKeys ?? row.keys);
  return keys.map((combo) => combo.split(" ").map((k) => (k === "Mod" ? "⌘" : k)).map((k) => (apple ? k : pcKey(k))));
}
