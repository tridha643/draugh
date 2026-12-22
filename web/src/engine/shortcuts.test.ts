import { describe, expect, it } from "vitest";
import { isApplePlatform, navShortcut, keyLabel } from "./shortcuts";

const key = (k: string, mods: Partial<{ code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  code: mods.code ?? "",
  metaKey: mods.metaKey ?? false,
  ctrlKey: mods.ctrlKey ?? false,
  shiftKey: mods.shiftKey ?? false,
  altKey: mods.altKey ?? false,
});

describe("navShortcut", () => {
  it("opens the Quick Switcher on ⌘K or Ctrl+K, in either case, and on nothing close to it", () => {
    expect(navShortcut(key("k", { metaKey: true }))).toBe("palette");
    expect(navShortcut(key("K", { ctrlKey: true }))).toBe("palette");
    expect(navShortcut(key("k", { metaKey: true, shiftKey: true }))).toBeNull();
    expect(navShortcut(key("k", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(navShortcut(key("k"))).toBeNull();
  });

  it("opens the shortcut sheet on ? and search on a bare /", () => {
    expect(navShortcut(key("?", { shiftKey: true, code: "Slash" }))).toBe("shortcuts");
    expect(navShortcut(key("/", { code: "Slash" }))).toBe("search");
    expect(navShortcut(key("/", { altKey: true }))).toBeNull();
    expect(navShortcut(key("?", { shiftKey: true, altKey: true }))).toBeNull();
    expect(navShortcut(key("/", { metaKey: true }))).toBeNull();
  });

  it("fits the board on ⇧1 by physical key, whatever character the layout types", () => {
    expect(navShortcut(key("!", { shiftKey: true, code: "Digit1" }))).toBe("fit");
    expect(navShortcut(key("1", { code: "Digit1" }))).toBeNull();
    expect(navShortcut(key("!", { shiftKey: true, code: "Digit1", metaKey: true }))).toBeNull();
  });

  it("clears on Escape with or without Shift or Alt, but not as a browser chord", () => {
    expect(navShortcut(key("Escape"))).toBe("escape");
    expect(navShortcut(key("Escape", { shiftKey: true }))).toBe("escape");
    expect(navShortcut(key("Escape", { altKey: true }))).toBe("escape");
    expect(navShortcut(key("Escape", { metaKey: true }))).toBeNull();
  });

  it("steps between cards on bare arrows and opens the selected card on Enter", () => {
    expect(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map((k) => navShortcut(key(k)))).toEqual(["up", "down", "left", "right"]);
    expect(navShortcut(key("Enter"))).toBe("open");
    expect(navShortcut(key("ArrowLeft", { shiftKey: true }))).toBeNull();
    expect(navShortcut(key("ArrowUp", { altKey: true, metaKey: true }))).toBeNull();
    expect(navShortcut(key("Enter", { shiftKey: true }))).toBeNull();
    expect(navShortcut(key("Enter", { altKey: true }))).toBeNull();
  });

  it("leaves every editing key alone, so read-only boards never arm a tool or delete", () => {
    for (const k of ["v", "p", "n", "q", "9", "Backspace", "Delete", "[", "]", " "]) expect(navShortcut(key(k)), k).toBeNull();
    for (const k of ["z", "a", "d", "b"]) expect(navShortcut(key(k, { metaKey: true })), `⌘${k}`).toBeNull();
    expect(navShortcut(key("H", { metaKey: true, shiftKey: true }))).toBeNull();
    expect(navShortcut(key("L", { shiftKey: true, code: "KeyL" }))).toBeNull();
  });
});

describe("isApplePlatform", () => {
  it("recognises Apple devices by platform string", () => {
    expect(["MacIntel", "macOS", "iPhone", "iPad"].map(isApplePlatform)).toEqual([true, true, true, true]);
    expect(["Win32", "Linux x86_64", ""].map(isApplePlatform)).toEqual([false, false, false]);
  });
});

describe("keyLabel", () => {
  it("keeps Mac glyphs on Apple keyboards and names the keys elsewhere", () => {
    expect(keyLabel("⌘⇧Z", true)).toBe("⌘⇧Z");
    expect(keyLabel("⌘⇧Z", false)).toBe("Ctrl+Shift+Z");
    expect(keyLabel("⇧1", false)).toBe("Shift+1");
    expect(keyLabel("P", false)).toBe("P");
  });
});
