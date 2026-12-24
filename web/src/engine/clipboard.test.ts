import { afterEach, describe, expect, it, vi } from "vitest";
import { writeClipboard } from "./clipboard";

class FakeItem {
  constructor(readonly parts: Record<string, Promise<Blob>>) {}
}

describe("writeClipboard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports false when the browser has no clipboard", async () => {
    vi.stubGlobal("navigator", {});
    expect(await writeClipboard("x", null)).toBe(false);
  });

  it("writes a ready string with writeText and reports a refusal as false", async () => {
    const written: string[] = [];
    vi.stubGlobal("navigator", { clipboard: { writeText: async (t: string) => void written.push(t) } });
    expect(await writeClipboard("hello", null)).toBe(true);
    expect(written).toEqual(["hello"]);
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => Promise.reject(new Error("denied")) } });
    expect(await writeClipboard("hello", null)).toBe(false);
  });

  it("claims pending text synchronously as a promise-valued ClipboardItem", async () => {
    const items: FakeItem[] = [];
    const writeText = vi.fn();
    vi.stubGlobal("ClipboardItem", FakeItem);
    vi.stubGlobal("navigator", { clipboard: { writeText, write: async (list: FakeItem[]) => void items.push(...list) } });
    let resolve = (_: string): void => undefined;
    const pending = new Promise<string>((done) => (resolve = done));
    const result = writeClipboard(pending, null);
    expect(items).toHaveLength(1);
    resolve("# Plan");
    expect(await result).toBe(true);
    expect(await (await items[0]?.parts["text/plain"])?.text()).toBe("# Plan");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to awaiting the text when ClipboardItem is missing or rejects a promise", async () => {
    const written: string[] = [];
    const writeText = async (t: string): Promise<void> => void written.push(t);
    vi.stubGlobal("ClipboardItem", undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await writeClipboard(Promise.resolve("one"), null)).toBe(true);
    vi.stubGlobal("ClipboardItem", FakeItem);
    vi.stubGlobal("navigator", { clipboard: { writeText, write: async () => Promise.reject(new Error("no promise items")) } });
    expect(await writeClipboard(Promise.resolve("two"), null)).toBe(true);
    expect(written).toEqual(["one", "two"]);
  });

  it("handles a failed fetch even if the clipboard never reads the item", async () => {
    vi.stubGlobal("ClipboardItem", FakeItem);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText, write: async () => undefined } });
    expect(await writeClipboard(Promise.reject(new Error("export failed")), null)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports false when the pending text itself fails", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => undefined } });
    expect(await writeClipboard(Promise.reject(new Error("markdown export → 404")), null)).toBe(false);
  });
});
