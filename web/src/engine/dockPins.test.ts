import { describe, expect, it } from "vitest";
import { DEFAULT_PINS, DOCK_PINS_KEY, isCustomized, loadPins, MAX_PINS, parsePins, savePins, togglePin, type PinId } from "./dockPins";

const VALID = new Set<string>(["pen", "arrow", "note", "laser", "diamond", "hand", "rect", "oval", "line", "text", "erase", "frame", "image"]);

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("dockPins", () => {
  it("defaults to pen, arrow, note when nothing or garbage is stored", () => {
    expect(parsePins(null, VALID)).toEqual(["pen", "arrow", "note"]);
    expect(parsePins("not json", VALID)).toEqual(DEFAULT_PINS);
    expect(parsePins('{"a":1}', VALID)).toEqual(DEFAULT_PINS);
    expect(parsePins('["pen","select"]', VALID)).toEqual(DEFAULT_PINS);
  });

  it("parses stored pins, deduping and capping at MAX_PINS", () => {
    expect(parsePins('["laser","diamond","laser"]', VALID)).toEqual(["laser", "diamond"]);
    const many = JSON.stringify([...VALID]);
    expect(parsePins(many, VALID)).toHaveLength(MAX_PINS);
  });

  it("pins append and unpins remove; pinning past the cap is a no-op", () => {
    let pins: PinId[] = [...DEFAULT_PINS];
    pins = togglePin(pins, "laser");
    pins = togglePin(pins, "diamond");
    pins = togglePin(pins, "note");
    expect(pins).toEqual(["pen", "arrow", "laser", "diamond"]);
    const full = [...VALID].slice(0, MAX_PINS) as PinId[];
    expect(togglePin(full, "image")).toEqual(full);
  });

  it("persists customized pins and clears storage on reset", () => {
    const storage = memoryStorage();
    savePins(storage, ["pen", "laser"]);
    expect(storage.data.get(DOCK_PINS_KEY)).toBe('["pen","laser"]');
    expect(loadPins(storage, VALID)).toEqual(["pen", "laser"]);
    expect(isCustomized(["pen", "laser"])).toBe(true);
    savePins(storage, DEFAULT_PINS);
    expect(storage.data.has(DOCK_PINS_KEY)).toBe(false);
    expect(isCustomized(DEFAULT_PINS)).toBe(false);
    expect(loadPins(storage, VALID)).toEqual(DEFAULT_PINS);
    expect(loadPins(null, VALID)).toEqual(DEFAULT_PINS);
  });

  it("survives a throwing storage (private mode)", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => undefined,
    };
    expect(loadPins(broken, VALID)).toEqual(DEFAULT_PINS);
    expect(() => savePins(broken, ["laser"])).not.toThrow();
  });
});
