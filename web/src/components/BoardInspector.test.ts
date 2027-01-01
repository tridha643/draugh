// @vitest-environment happy-dom
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PickedElement } from "../engine/bridge";
import type { BoardStateHandle } from "../hooks/boardStateHandle";
import { useInspector, type InspectorController } from "../hooks/useInspector";
import type { Board, Card, Tool } from "../types";
import type { UseKeyboardShortcutsOptions } from "../hooks/keyboardShortcutOptions";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { BoardInspector } from "./BoardInspector";

const card = (id: string): Card => ({ id, kind: "html", title: id, rev: 1, order: 0, frame: { x: 0, y: 0, w: 640, h: 300 } });
const pick = (selector: string, from?: string): PickedElement => {
  const rect = { x: 0, y: 0, w: 80, h: 20 };
  return { element: { selector, tag: "p", textSnippet: "", outerHtmlSnippet: "", view: { rev: 1, props: {} } }, rect, ...(from ? { from: { selector: from, rect } } : {}) };
};

let root: Root;
let inspector: InspectorController;
let inspecting: string | null;
let state: BoardStateHandle;
let tool: Tool;
let focusMark: string | null;
let setFocusMark: (id: string | null) => void;
const stateRef = { get current() { return state; } };
const addNote = vi.fn();
const deleteSelection = vi.fn(() => true);
const onNotify = vi.fn();
const writeText = vi.fn(async (_text: string) => undefined);

function Probe({ diveId }: { readonly diveId: string | null }) {
  const [inspectId, setInspectId] = useState<string | null>(null);
  inspecting = inspectId;
  const focus = useState<string | null>(null);
  [focusMark] = focus;
  setFocusMark = focus[1];
  inspector = useInspector(stateRef, { inspectId, setInspectId, focusMark, setFocusMark: focus[1] }, addNote, tool);
  useKeyboardShortcuts({
    diveId, readonlyRef: { current: false }, abortGestureRef: { current: () => false }, gestureRef: { current: null },
    chrome: { searchOpen: false, setPopover: vi.fn(), setSearchQuery: vi.fn() }, setSpaceHeld: vi.fn(), setHoverCardId: vi.fn(), setToolFromKeyboard: vi.fn(),
    selectionState: { deleteSelection, clearAllSelections: vi.fn(), selectionRef: { current: { selection: new Set(["plan"]), inkSelection: new Set() } } },
  } as unknown as UseKeyboardShortcutsOptions);
  return createElement(BoardInspector, { state, inspector, measuring: inspectId !== null, diveId, onNotify });
}

function changeBoard(change: Partial<Board> = {}, readonly = false) {
  const board: Board = { cards: [card("plan"), card("other")], frames: [], edges: [], marks: [], ink: [], seq: 1, ...change };
  state = { board, present: () => board, palette: "night", readonly, client: { board: "rail" } } as unknown as BoardStateHandle;
}
function show(change: Partial<Board> = {}, readonly = false, diveId: string | null = null) {
  changeBoard(change, readonly);
  flushSync(() => root.render(createElement(Probe, { diveId })));
}
const act = (run: () => void) => flushSync(run);
const panel = () => document.querySelector<HTMLElement>(".inspector");
const button = (name: string) => [...document.querySelectorAll("button")].find((el) => el.textContent === name);
const open = async (selector = "h1") => {
  act(() => inspector.onInspect("plan"));
  act(() => inspector.onPicked("plan", pick(selector)));
  await vi.waitFor(() => expect(panel()).not.toBeNull());
};

beforeEach(() => {
  tool = "select";
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  show();
});
afterEach(() => {
  flushSync(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("ignores a pick nobody asked for, from this Card or another", () => {
  act(() => inspector.onPicked("plan", pick("h1")));
  expect(inspector.inspection).toBeNull();
  act(() => inspector.onInspect("plan"));
  act(() => inspector.onPicked("other", pick("h1")));
  act(() => inspector.onPicked("plan", pick("h2", "h1")));
  expect([inspector.inspection, inspecting]).toEqual([null, "plan"]);
});

it("keeps Delete and other plain keys from the Card selected behind the panel", async () => {
  await open();
  const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true }));
  await vi.waitFor(() => expect(document.activeElement).toBe(panel()));
  for (const el of [panel()!, button("Copy")!]) for (const key of ["Delete", "Backspace"]) press(el, key);
  expect(deleteSelection).not.toHaveBeenCalled();
  press(document.body, "Delete");
  expect(deleteSelection).toHaveBeenCalledOnce();
  press(panel()!, "Escape");
  await vi.waitFor(() => expect(panel()).toBeNull());
});

it.each(["Measure to another element", "Comment"])("keeps the keyboard when the Card changes while %s has it", async (name) => {
  await open();
  await vi.waitFor(() => expect(document.activeElement).toBe(panel()));
  button(name)!.focus();
  show({ cards: [{ ...card("plan"), rev: 2 }] });
  await vi.waitFor(() => expect(document.activeElement).toBe(panel()));
});

it("leaves the keyboard elsewhere when the Card changes", async () => {
  await open();
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  show({ cards: [{ ...card("plan"), rev: 2 }] });
  await vi.waitFor(() => expect(panel()!.textContent).toContain("Pick again"));
  expect(document.activeElement).toBe(field);
});

it("drops a distance that arrives after the Card changed, and keeps the warning", async () => {
  await open();
  act(() => inspector.onMeasure());
  const resized = { ...card("plan"), frame: { ...card("plan").frame, w: 400 } };
  changeBoard({ cards: [resized] });
  act(() => inspector.onPicked("plan", pick("h2", "h1")));
  expect([inspecting, inspector.inspection?.measured]).toEqual([null, null]);
  show({ cards: [resized] });
  expect(panel()!.textContent).toContain("The Card was resized after you measured.");
});

it.each([
  ["resized", { cards: [{ ...card("plan"), frame: { ...card("plan").frame, h: 90 } }] }, false],
  ["revised", { cards: [{ ...card("plan"), rev: 2 }] }, false],
  ["deleted", { cards: [] }, false],
  ["read-only", {}, true],
])("adds no note when the Card was %s just before the click", async (_, change, readonly) => {
  await open();
  changeBoard(change, readonly);
  act(() => button("Comment")!.click());
  expect(addNote).not.toHaveBeenCalled();
});

it("adds a note only when asked, with the element that was picked", async () => {
  await open();
  expect(addNote).not.toHaveBeenCalled();
  act(() => button("Comment")!.click());
  expect(addNote).toHaveBeenCalledExactlyOnceWith("plan", pick("h1"));
  expect(panel()).toBeNull();
});

it("measures from the shown element, and starts over when the page measured from another one", async () => {
  await open();
  act(() => button("Measure to another element")!.click());
  expect([inspecting, inspector.inspectedId]).toEqual(["plan", "plan"]);
  act(() => inspector.onPicked("plan", pick("h2", "h1")));
  expect(inspecting).toBeNull();
  expect(panel()!.textContent).toContain("Distance to <h2>");
  act(() => inspector.onMeasure());
  act(() => inspector.onPicked("plan", pick("h2", "h3")));
  expect([inspecting, inspector.inspectedId]).toEqual(["plan", null]);
});

it("offers a new pick instead of measuring once the Card has a new revision", async () => {
  await open();
  show({ cards: [{ ...card("plan"), rev: 2 }] });
  expect(panel()!.querySelector('[role="status"]')!.textContent).toContain("This Card is now v2.");
  expect(button("Measure to another element")).toBeUndefined();
  expect(button("Comment")).toHaveProperty("disabled", true);
  act(() => button("Pick again")!.click());
  expect([inspecting, panel()]).toEqual(["plan", null]);
});

it("copies the measurements or a message for an agent, and says when it can't", async () => {
  const nextNotice = () => {
    const done = Promise.withResolvers<string>();
    onNotify.mockImplementationOnce((message: string) => done.resolve(message));
    return done.promise;
  };
  await open();
  const first = nextNotice();
  act(() => button("Copy")!.click());
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Size: 80 × 20px/));
  await first;
  const second = nextNotice();
  act(() => button("Copy for agent")!.click());
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Draugh element on Board rail\nCard: plan \(card id: plan\)/));
  expect(await second).toBe("Copied. Paste it to your agent");
  const failed = nextNotice();
  writeText.mockRejectedValueOnce(Error("denied"));
  act(() => button("Copy")!.click());
  expect(await failed).toBe("Couldn’t copy to clipboard");
  expect(addNote).not.toHaveBeenCalled();
});

it("closes on Escape, but first stops a measurement", async () => {
  await open();
  const escape = () => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  act(() => inspector.onMeasure());
  escape();
  expect(panel()).not.toBeNull();
  act(() => inspector.onInspect(null));
  escape();
  expect(panel()).toBeNull();
});

it("hides for a deleted Card or a deep dive, and offers no note to someone who can only read", async () => {
  await open();
  show({}, true);
  expect([button("Comment"), button("Copy for agent") !== undefined]).toEqual([undefined, true]);
  show({}, false, "plan");
  expect(panel()).toBeNull();
  show({ cards: [card("other")] });
  expect(panel()).toBeNull();
});

it("keeps the commented element outlined while its new note is being written, until the next pick", () => {
  const { element } = pick("h1");
  const note = { text: "", dx: 0, dy: 0 };
  show({ marks: [
    { id: "m1", label: "#m1", cardId: "plan", status: "open", note, element },
    { id: "m2", label: "#m2", cardId: "plan", status: "open", note },
  ] });
  act(() => setFocusMark("m1"));
  expect(inspector.inspectedId).toBe("plan");
  act(() => inspector.onInspect("plan", true));
  expect([inspector.inspectedId, focusMark, inspector.commenting]).toEqual([null, null, true]);
  act(() => inspector.onInspect("plan"));
  expect(inspector.commenting).toBe(false);
  act(() => inspector.onInspect(null));
  expect(inspector.inspectedId).toBeNull();
  act(() => setFocusMark("m2"));
  expect(inspector.inspectedId).toBeNull();
});

it("stops picking when another drawing tool is chosen", async () => {
  act(() => inspector.onInspect("plan", true));
  expect(inspecting).toBe("plan");
  tool = "note";
  show();
  await vi.waitFor(() => expect(inspecting).toBeNull());
});

it.each([
  ["moves off the picked element", 900, "true"],
  ["stays put when the element is clear of it", 100, null],
])("%s", async (_, x, aside) => {
  const canvas = document.querySelector("div")!.appendChild(document.createElement("div"));
  canvas.innerHTML = '<div class="card" data-card-id="plan"><iframe></iframe></div>';
  const size = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches(".inspector") ? new DOMRect(800, 0, 280, 500) : new DOMRect(x, 0, 320, 150);
  });
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  await open();
  expect(panel()!.getAttribute("data-aside")).toBe(aside);
  size.mockRestore();
  width.mockRestore();
});
