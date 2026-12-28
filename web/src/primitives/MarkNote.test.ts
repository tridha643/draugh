// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteSendState } from "../engine/sentNotes";
import type { Mark } from "../types";
import { MarkNote } from "./MarkNote";

const SAVED: Mark = { id: "m1", label: "#m1", cardId: null, status: "open", note: { text: "tighten the hero", dx: 0, dy: 0 } };
const FRESH: Mark = { id: "local-1", label: "#m2", cardId: null, status: "open", note: { text: "", dx: 0, dy: 0 } };

let root: Root | null = null;
let host: HTMLElement | null = null;

function mount(mark: Mark, over: { sendState?: NoteSendState; onSend?: (id: string) => Promise<boolean>; onCopyForAgent?: (id: string) => Promise<boolean> } = {}) {
  const onCommit = vi.fn();
  const onInput = vi.fn();
  const onEditing = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  flushSync(() =>
    root?.render(
      createElement(MarkNote, {
        mark,
        at: { x: 0, y: 0 },
        sendState: over.sendState ?? "draft",
        onInput,
        onCommit,
        onEditing,
        onResolve: () => undefined,
        onCopyForAgent: over.onCopyForAgent ?? (async () => true),
        onSend: over.onSend ?? (async () => true),
        onHeadPointerDown: () => undefined,
        onResizePointerDown: () => undefined,
      }),
    ),
  );
  const text = host.querySelector("textarea");
  if (!text) throw new Error("no textarea");
  const q = (selector: string): HTMLButtonElement | null => host?.querySelector<HTMLButtonElement>(selector) ?? null;
  return { text, onCommit, onInput, onEditing, send: () => q("[data-mark-send]"), copy: () => q(".mark-note__copy"), chip: () => host?.querySelector(".mark-note__sendstate") ?? null };
}

const type = (text: HTMLTextAreaElement, value: string): void => {
  flushSync(() => {
    text.focus();
    text.value = value;
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const press = (el: HTMLElement, init: KeyboardEventInit): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  flushSync(() => el.dispatchEvent(event));
  return event;
};

const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
};

const shown = (button: HTMLButtonElement | null): string[] => [...(button?.querySelectorAll(".icon-morph__item[data-on]") ?? [])].map((el) => (el.querySelector(".icon-morph__spinner") ? "spinner" : "icon"));

afterEach(() => {
  flushSync(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.restoreAllMocks();
});

describe("sticky note keyboard contract", () => {
  it("Escape cancels: the saved text comes back and the note reports a cancel, not a save", () => {
    const note = mount(SAVED);
    type(note.text, "tighten the hero and the footer");
    press(note.text, { key: "Escape" });
    expect(note.text.value).toBe("tighten the hero");
    expect(note.onCommit).toHaveBeenCalledTimes(1);
    expect(note.onCommit).toHaveBeenCalledWith("m1", "tighten the hero", "cancel", true);
  });

  it("Cmd+Enter and Ctrl+Enter send what was typed and leave edit mode", () => {
    for (const chord of [{ metaKey: true }, { ctrlKey: true }]) {
      const note = mount(SAVED);
      type(note.text, "tighten the hero and the footer");
      const event = press(note.text, { key: "Enter", ...chord });
      expect(event.defaultPrevented).toBe(true);
      expect(note.onCommit).toHaveBeenCalledTimes(1);
      expect(note.onCommit).toHaveBeenCalledWith("m1", "tighten the hero and the footer", "send", true);
      expect(document.activeElement).not.toBe(note.text);
      flushSync(() => root?.unmount());
      host?.remove();
    }
  });

  it("Shift+Enter stays a newline and commits nothing", () => {
    const note = mount(SAVED);
    type(note.text, "line one");
    expect(press(note.text, { key: "Enter", shiftKey: true }).defaultPrevented).toBe(false);
    expect(note.onCommit).not.toHaveBeenCalled();
  });

  it("Tab saves without blurring, so the next note can take the caret", () => {
    const note = mount(SAVED);
    type(note.text, "first note");
    press(note.text, { key: "Tab" });
    expect(note.onCommit).toHaveBeenCalledWith("m1", "first note", "tab", true);
    flushSync(() => note.text.blur());
    expect(note.onCommit).toHaveBeenCalledTimes(1);
  });

  it("lets Cmd/Ctrl +, - and 0 reach the board's zoom handler, and keeps every other key inside the note", () => {
    const note = mount(SAVED);
    const heard: string[] = [];
    const onKey = (e: KeyboardEvent): void => void heard.push(e.key);
    window.addEventListener("keydown", onKey);
    type(note.text, "typing");
    press(note.text, { key: "=", code: "Equal", metaKey: true });
    press(note.text, { key: "-", code: "Minus", ctrlKey: true });
    press(note.text, { key: "0", code: "Digit0", metaKey: true });
    press(note.text, { key: "v" });
    press(note.text, { key: "Backspace" });
    press(note.text, { key: "0", code: "Digit0" });
    window.removeEventListener("keydown", onKey);
    expect(heard).toEqual(["=", "-", "0"]);
    expect(note.onCommit).not.toHaveBeenCalled();
  });
});

describe("sticky note Tab", () => {
  it("leaves Tab to the browser until something is typed in this edit, then commits as a tab", () => {
    const note = mount(SAVED);
    flushSync(() => note.text.focus());
    expect(press(note.text, { key: "Tab" }).defaultPrevented).toBe(false);
    expect(note.onCommit).not.toHaveBeenCalled();
    type(note.text, "tighten the hero copy");
    expect(press(note.text, { key: "Tab" }).defaultPrevented).toBe(true);
    expect(note.onCommit).toHaveBeenCalledWith("m1", "tighten the hero copy", "tab", true);
  });

  it("forgets typing from an earlier edit once the note is focused again", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const note = mount(SAVED);
    type(note.text, "tighten the hero copy");
    flushSync(() => note.text.blur());
    flushSync(() => note.text.focus());
    expect(press(note.text, { key: "Tab" }).defaultPrevented).toBe(false);
  });
});

describe("sticky note blur", () => {
  it("commits what was typed when focus really moves on, and says the note was touched", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const note = mount(FRESH);
    type(note.text, "a real draft");
    flushSync(() => note.text.blur());
    expect(note.onCommit).toHaveBeenCalledWith("local-1", "a real draft", "blur", true);
    expect(note.onEditing).toHaveBeenLastCalledWith("local-1", false);
  });

  it("reports an untouched note as untouched, so only that one may be pruned", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const note = mount(FRESH);
    flushSync(() => note.text.focus());
    flushSync(() => note.text.blur());
    expect(note.onCommit).toHaveBeenCalledWith("local-1", "", "blur", false);
  });

  it("keeps the edit open when the whole window loses focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const note = mount(FRESH);
    type(note.text, "half a thought");
    flushSync(() => note.text.blur());
    expect(note.onCommit).not.toHaveBeenCalled();
    expect(note.onEditing).toHaveBeenLastCalledWith("local-1", true);
  });
});

describe("sticky note send state", () => {
  it("spells out Draft, Sent and Edited on a human note", () => {
    for (const [state, label] of [["draft", "Draft"], ["sent", "Sent"], ["edited", "Edited"]] as const) {
      const note = mount(SAVED, { sendState: state });
      expect(note.chip()?.textContent).toBe(label);
      expect(host?.querySelector(".mark-note")?.getAttribute("data-send-state")).toBe(state);
      flushSync(() => root?.unmount());
      host?.remove();
    }
  });

  it("shows no send state or Send button on an agent note", () => {
    const note = mount({ ...SAVED, authorKind: "agent", author: "codex@vps-1" });
    expect(note.chip()).toBeNull();
    expect(note.send()).toBeNull();
  });

  it("disables Send and Copy on an unsaved note until it has text", () => {
    const note = mount(FRESH);
    expect(note.send()?.disabled).toBe(true);
    expect(note.copy()?.disabled).toBe(true);
    type(note.text, "now it says something");
    expect(note.send()?.disabled).toBe(false);
    expect(note.copy()?.disabled).toBe(false);
    type(note.text, "   ");
    expect(note.send()?.disabled).toBe(true);
  });

  it("hides Send once the agent has answered, until the note is edited", () => {
    const answered = { ...SAVED, status: "addressed" as const };
    expect(mount(answered, { sendState: "answered" }).send()).toBeNull();
    expect(mount(answered, { sendState: "edited" }).send()?.disabled).toBe(false);
  });

  it("keeps Send enabled on a saved note with no text, such as a red-pen mark's margin note", () => {
    const note = mount({ ...SAVED, note: { text: "", dx: 0, dy: 0 } });
    expect(note.send()?.disabled).toBe(false);
  });

  it("morphs Send into a spinner while sending, then into a check, and back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finish = (_ok: boolean): void => undefined;
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const note = mount(SAVED, { onSend });
    expect(note.send()?.querySelectorAll(".icon-morph__item")).toHaveLength(3);
    expect(shown(note.send())).toEqual(["icon"]);

    flushSync(() => note.send()?.click());
    expect(onSend).toHaveBeenCalledWith("m1");
    expect(shown(note.send())).toEqual(["spinner"]);
    expect(note.send()?.disabled).toBe(true);

    finish(true);
    await advance(0);
    expect(shown(note.send())).toEqual(["icon"]);
    expect(note.send()?.querySelector(".icon-morph__item[data-on]")).toBe(note.send()?.querySelectorAll(".icon-morph__item")[2]);
    expect(note.send()?.disabled).toBe(false);

    await advance(1400);
    expect(note.send()?.querySelector(".icon-morph__item[data-on]")).toBe(note.send()?.querySelectorAll(".icon-morph__item")[0]);
    vi.useRealTimers();
  });

  it("goes straight back to Send when the send fails, and shows a check only for a copy that worked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const note = mount(SAVED, { onSend: async () => false, onCopyForAgent: async () => false });
    flushSync(() => note.send()?.click());
    await advance(0);
    expect(note.send()?.querySelector(".icon-morph__item[data-on]")).toBe(note.send()?.querySelectorAll(".icon-morph__item")[0]);
    flushSync(() => note.copy()?.click());
    await advance(0);
    expect(note.copy()?.hasAttribute("data-copied")).toBe(false);
    vi.useRealTimers();
  });

  it("morphs Copy into a check for a moment after a successful copy", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const note = mount(SAVED);
    flushSync(() => note.copy()?.click());
    await advance(0);
    expect(note.copy()?.hasAttribute("data-copied")).toBe(true);
    expect(note.copy()?.querySelector(".icon-morph__item[data-on]")).toBe(note.copy()?.querySelectorAll(".icon-morph__item")[1]);
    await advance(1400);
    expect(note.copy()?.hasAttribute("data-copied")).toBe(false);
    vi.useRealTimers();
  });
});

describe("sticky note replies", () => {
  const reply = (instance: string, body: string, status = "addressed") => ({ instance, body, status, at: "2026-12-24T10:00:00.000Z" });
  const answered = (replies: Mark["replies"], note: Partial<NonNullable<Mark["note"]>> = {}): Mark => ({
    ...SAVED,
    status: "addressed",
    note: { text: "tighten the hero", dx: 0, dy: 0, ...note },
    replies,
  });
  const box = (): HTMLElement | null => host?.querySelector<HTMLElement>(".mark-note") ?? null;
  const more = (): HTMLButtonElement | null => host?.querySelector<HTMLButtonElement>(".mark-note__more") ?? null;

  it("keeps a reply's paragraphs, and shows a status only when it differs from the note's", () => {
    mount(answered([reply("claude@mac", "One.\n\nTwo.", "working")]));
    expect([...(host?.querySelectorAll(".mark-note__reply-body p") ?? [])].map((p) => p.textContent)).toEqual(["One.", "Two."]);
    expect(host?.querySelector(".mark-note__reply-by")?.textContent).toContain("working");
    mount(answered([reply("claude@mac", "Done")]));
    expect(host?.querySelector(".mark-note__reply-by")?.textContent).not.toContain("addressed");
  });

  it("folds every reply but the latest", () => {
    mount(answered([reply("a@x", "first"), reply("b@x", "second"), reply("c@x", "third")]));
    expect(host?.querySelectorAll("details.mark-note__reply:not([open])")).toHaveLength(2);
    expect(host?.querySelector("div.mark-note__reply")?.textContent).toContain("third");
  });

  it("fits the replies instead of keeping a saved height", () => {
    mount(answered([reply("a@x", "Done")], { w: 484, h: 900 }));
    expect(box()?.style.width).toBe("484px");
    expect(box()?.style.minHeight).toBe("");
    mount(answered([reply("a@x", "Done")]));
    expect(box()?.style.width).toBe("340px");
    mount({ ...SAVED, note: { text: "x", dx: 0, dy: 0, w: 484, h: 300 } });
    expect(box()?.style.minHeight).toBe("300px");
  });

  it("offers Show more only when the reply is too tall", () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(216);
    mount(answered([reply("a@x", "short")]));
    expect(more()).toBeNull();
    height.mockReturnValue(400);
    mount(answered([reply("a@x", "long")]));
    const body = host?.querySelector(".mark-note__reply-body");
    expect(body?.hasAttribute("data-clamped")).toBe(true);
    flushSync(() => more()?.click());
    expect(body?.hasAttribute("data-clamped")).toBe(false);
    expect(more()?.textContent).toBe("Show less");
  });
});

it.each([
  ["Reserve seat", "Comment on “Reserve seat”"],
  ["Reserve two seats on the first train out", "Comment on “Reserve two seats on the fi…”"],
  ["", "Comment on <button>"],
])("says which element an empty note is about: %s", (textSnippet, prompt) => {
  const element = { selector: "#buy", tag: "button", textSnippet, outerHtmlSnippet: "" };
  expect(mount({ ...FRESH, element }).text.placeholder).toBe(prompt);
});
