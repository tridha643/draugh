import { describe, expect, it } from "vitest";
import { isGesture, rowCombos, SHORTCUT_SECTIONS } from "./shortcutSheet";

describe("shortcut sheet", () => {
  it("groups the shortcuts by Canvas, Tools, Selection, Review, Views and Sidebar", () => {
    expect(SHORTCUT_SECTIONS.map((s) => s.title)).toEqual(["Canvas", "Tools", "Selection", "Review", "Views", "Sidebar"]);
    expect(SHORTCUT_SECTIONS.every((s) => s.rows.length > 0)).toBe(true);
  });

  it("lists separate shortcuts for fitting the board and selection", () => {
    const canvas = SHORTCUT_SECTIONS.find((s) => s.title === "Canvas");
    expect(canvas?.rows.filter((row) => row.label.startsWith("Fit"))).toEqual([
      { label: "Fit the whole board", keys: ["⇧ 1"] },
      { label: "Fit selection", keys: ["⇧ 2"] },
    ]);
  });

  it("lists the Quick Switcher and the sheet itself", () => {
    const views = SHORTCUT_SECTIONS.find((s) => s.title === "Views")?.rows.map((r) => r.label) ?? [];
    expect(views).toEqual(expect.arrayContaining(["Quick switcher", "Keyboard shortcuts"]));
  });

  it("never lists the same action twice in a section", () => {
    for (const section of SHORTCUT_SECTIONS) {
      const labels = section.rows.map((r) => r.label);
      expect(new Set(labels).size, section.title).toBe(labels.length);
    }
  });
});

describe("rowCombos", () => {
  it("draws Mod as ⌘ on Apple keyboards and Ctrl elsewhere", () => {
    const row = { label: "Quick switcher", keys: ["Mod K"] };
    expect(rowCombos(row, true)).toEqual([["⌘", "K"]]);
    expect(rowCombos(row, false)).toEqual([["Ctrl", "K"]]);
    expect(rowCombos({ label: "Redo", keys: ["Mod ⇧ Z", "⌫"] }, false)).toEqual([["Ctrl", "Shift", "Z"], ["Backspace"]]);
  });

  it("keeps each alternative as its own combo", () => {
    expect(rowCombos({ label: "Select", keys: ["V", "1"] }, true)).toEqual([["V"], ["1"]]);
  });

  it("tells hand gestures apart from the keys held with them", () => {
    const gestures = SHORTCUT_SECTIONS.flatMap((s) => s.rows.flatMap((row) => rowCombos(row, true).flat().filter(isGesture)));
    expect(new Set(gestures)).toEqual(new Set(["drag", "scroll", "pinch"]));
    expect(rowCombos({ label: "Pan", keys: ["Space drag"] }, true)[0]?.map(isGesture)).toEqual([false, true]);
  });

  it("swaps in the PC keys where they differ by more than the modifier", () => {
    const row = { label: "Previous / next board", keys: ["⌘ ⌥ ↑", "⌘ ⌥ ↓"], pcKeys: ["Alt [", "Alt ]"] };
    expect(rowCombos(row, true)).toEqual([["⌘", "⌥", "↑"], ["⌘", "⌥", "↓"]]);
    expect(rowCombos(row, false)).toEqual([["Alt", "["], ["Alt", "]"]]);
  });
});
