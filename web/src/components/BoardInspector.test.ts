// @vitest-environment happy-dom
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PickedElement } from "../engine/bridge";
import type { BoardStateHandle } from "../hooks/boardStateHandle";
import { useInspector, type InspectorController } from "../hooks/useInspector";
import type { Board, Card } from "../types";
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
const onAddNote = vi.fn();
const onNotify = vi.fn();
const writeText = vi.fn(async (_text: string) => undefined);

function Probe({ diveId }: { readonly diveId: string | null }) {
  const [inspectId, setInspectId] = useState<string | null>(null);
  inspecting = inspectId;
  inspector = useInspector({ current: state }, { inspectId, setInspectId });
  return createElement(BoardInspector, { state, inspector, measuring: inspectId !== null, diveId, onAddNote, onNotify });
}

function show(change: Partial<Board> = {}, readonly = false, diveId: string | null = null) {
  const board: Board = { cards: [card("plan"), card("other")], frames: [], edges: [], marks: [], ink: [], seq: 1, ...change };
  state = { board, present: () => board, palette: "night", readonly, client: { board: "rail" } } as unknown as BoardStateHandle;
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

it("adds a note only when asked, with the element that was picked", async () => {
  await open();
  expect(onAddNote).not.toHaveBeenCalled();
  act(() => button("Add note")!.click());
  expect(onAddNote).toHaveBeenCalledExactlyOnceWith("plan", pick("h1"));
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
  act(() => button("Pick again")!.click());
  expect([inspecting, panel()]).toEqual(["plan", null]);
});

it("copies the measurements or a message for an agent, and says when it can't", async () => {
  await open();
  act(() => button("Copy")!.click());
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Size: 80 × 20px/));
  act(() => button("Copy for agent")!.click());
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Draugh element on Board rail\nCard: plan \(card id: plan\)/));
  await vi.waitFor(() => expect(onNotify).toHaveBeenLastCalledWith("Copied. Paste it to your agent"));
  writeText.mockRejectedValueOnce(Error("denied"));
  act(() => button("Copy")!.click());
  await vi.waitFor(() => expect(onNotify).toHaveBeenLastCalledWith("Couldn’t copy to clipboard"));
  expect(onAddNote).not.toHaveBeenCalled();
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
  expect([button("Add note"), button("Copy for agent") !== undefined]).toEqual([undefined, true]);
  show({}, false, "plan");
  expect(panel()).toBeNull();
  show({ cards: [card("other")] });
  expect(panel()).toBeNull();
});
