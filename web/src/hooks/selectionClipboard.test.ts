// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Board } from "../types";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { useCardInsertions } from "./useCardInsertions";
import { captureSelection, makeCopies, rememberSelection } from "./selectionClipboard";

const view = { x: 0, y: 0, w: 800, h: 600 };
const board: Board = {
  cards: [{ id: "a", title: "A", rev: 1, order: 0, kind: "md", frame: { x: 10, y: 20, w: 100, h: 100 } }],
  frames: [{ id: "f", name: "Frame", ...view }],
  ink: [
    { id: "b", seed: 1, groupId: "g", kind: "text", text: "Label", x: 200, y: 100, size: 16 },
    { id: "c", seed: 2, groupId: "g", kind: "arrow", x1: 110, x2: 200, y1: 70, y2: 100,
      strokeStyle: "smooth", fillStyle: "solid",
      startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
      endBinding: { targetKind: "shape", targetId: "b", anchor: "w" } },
  ],
  marks: [], edges: [], seq: 0,
};
const selection = {
  selection: new Set(["a"]), inkSelection: new Set(["b"]), selectedFrame: null,
  selectedNotes: new Set<string>(), selectedEdge: null, engaged: null, editingNote: null,
};

it("copies a frame with the cards and loose shapes it carries", () => {
  const source = captureSelection(board, { ...selection, selection: new Set(), inkSelection: new Set(), selectedFrame: "f" }, false)!;
  const copy = makeCopies(source, view);
  expect(copy.selectedFrame).toBe(copy.frames[0]?.id);
  expect(copy.cards[0]?.frame.x).toBe(826);
  expect(copy.ink[0]).toMatchObject({ x: 1016 });
});

it.each([false, true])("pastes mixed selections twice and leaves text inputs alone (online %s)", async (online) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ content: "Original body" })));
  let current = board;
  const restoreSelectionSnapshot = vi.fn();
  const options = {
    client: {
      online,
      createCard: async (id: string, data: { content: string }) => {
        expect(data.content).toBe("Original body");
        current = { ...current, cards: [...current.cards, { ...board.cards[0]!, ...data, id }] };
        return true;
      },
    },
    stateRef: { current: { present: () => current, refresh: vi.fn(), commitBoard: (next: Board) => { current = next; } } },
    worldRef: { current: null },
    readonlyRef: { current: false },
    selectionState: { selectionRef: { current: selection }, restoreSelectionSnapshot, setEngaged: vi.fn() },
    cameraController: { viewportWorld: () => view },
  } as unknown as CardInsertionOptions;
  function Harness() {
    useCardInsertions(options);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const data = new DataTransfer();
  const send = (type: string, target: EventTarget = window) =>
    target.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, cancelable: true, bubbles: true }));
  const input = document.body.appendChild(document.createElement("textarea"));
  try {
    flushSync(() => root.render(createElement(Harness)));
    expect(send("copy", input)).toBe(true);
    expect(send("copy")).toBe(false);
    expect(send("paste", input)).toBe(true);
    expect(send("paste")).toBe(false);
    await vi.waitFor(() => expect(current.cards).toHaveLength(2));
    expect(send("paste")).toBe(false);
    await vi.waitFor(() => expect(current.ink).toHaveLength(6));
    expect(current.cards.map((c) => c.frame.x)).toEqual([10, 26, 42]);
    expect(current.ink[3]).toMatchObject({
      groupId: current.ink[2]?.groupId,
      startBinding: { targetId: current.cards[1]?.id },
      endBinding: { targetId: current.ink[2]?.id },
    });
    expect(new Set(current.ink.map((s) => s.groupId)).size).toBe(3);
    expect(restoreSelectionSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({
      cards: new Set([current.cards[2]?.id]), ink: new Set(current.ink.slice(4).map((s) => s.id)),
    }));
  } finally {
    flushSync(() => root.unmount());
    input.remove();
    vi.unstubAllGlobals();
  }
});

it("copies a frame across editor remounts and centers it in the destination with fresh bindings", async () => {
  const fetchCard = vi.fn(async () => Response.json({ content: "From source", kits: ["base"] }));
  vi.stubGlobal("fetch", fetchCard);
  const data = new DataTransfer();
  const dispatch = (type: string) =>
    window.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, cancelable: true }));
  const root = createRoot(document.createElement("div"));
  let dest: Board = { ...board, frames: [], ink: [] };
  const pasted = Promise.withResolvers<void>();
  const restoreSelectionSnapshot = vi.fn(() => pasted.resolve());
  const createCard = vi.fn(async (id: string, card: typeof board.cards[number]) => {
    dest = { ...dest, cards: [...dest.cards, { ...card, id }] };
    return true;
  });
  function Editor({ id, readonly = false }: { id: string; readonly?: boolean }) {
    useCardInsertions({
      client: { board: id, online: true, createCard },
      stateRef: { current: {
        present: () => id === "source" ? board : dest,
        refresh: vi.fn(), commitBoard: (next: Board) => { dest = next; },
      } },
      worldRef: { current: null },
      readonlyRef: { current: readonly },
      selectionState: {
        selectionRef: { current: { ...selection, selectedFrame: "f" } },
        restoreSelectionSnapshot, setEngaged: vi.fn(),
      },
      cameraController: { viewportWorld: () => view, revealFrame: vi.fn() },
    } as unknown as CardInsertionOptions);
    return null;
  }
  try {
    const mount = (id: string, readonly = false) =>
      flushSync(() => root.render(createElement(Editor, { key: id, id, readonly })));
    mount("source");
    expect(dispatch("copy")).toBe(false);
    expect(fetchCard).toHaveBeenCalledWith("/v1/cards/a?raw=1&board=source");
    expect(data.getData("text/plain")).not.toContain("From source");
    mount("locked", true);
    expect(dispatch("paste")).toBe(true);
    expect(createCard).not.toHaveBeenCalled();
    mount("dest");
    expect(dispatch("paste")).toBe(false);
    await pasted.promise;
    expect(dest.frames).toHaveLength(1);
    expect(dest.frames[0]).toMatchObject(view);
    expect(dest.cards[0]).toBe(board.cards[0]);
    expect(dest.cards[1]).toMatchObject({ content: "From source", kits: ["base"] });
    expect(dest.ink[1]).toMatchObject({
      startBinding: { targetId: dest.cards[1]?.id },
      endBinding: { targetId: dest.ink[0]?.id },
    });
    expect(restoreSelectionSnapshot).toHaveBeenCalledWith(expect.objectContaining({ frame: dest.frames[0]?.id }));
  } finally {
    flushSync(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shares only the last copy with another tab that presents its token", async () => {
  const source = captureSelection(board, selection, false, "source")!;
  rememberSelection(source);
  vi.resetModules();
  const other = await import("./selectionClipboard");
  expect(other.findSelection("not-a-clipboard-token")).toBeNull();
  const remote = await other.findSelection(source.token);
  expect(remote?.boardId).toBe("source");
  expect(remote?.cards).toEqual(source.cards);
  expect(remote?.ink).toEqual(source.ink);
});

it("pastes an editable tldraw selection in view as one edit, with fresh IDs and bindings", async () => {
  const committed = Promise.withResolvers<void>();
  const commitBoard = vi.fn<(next: Board) => void>(() => committed.resolve());
  const restoreSelectionSnapshot = vi.fn();
  const toasted = Promise.withResolvers<void>();
  const showToast = vi.fn(() => toasted.resolve());
  const readonlyRef = { current: false };
  function Editor() {
    useCardInsertions({
      client: {}, readonlyRef, showToast,
      stateRef: { current: { loaded: true, present: () => board, commitBoard } },
      selectionState: { restoreSelectionSnapshot, setEngaged: vi.fn() },
      cameraController: { viewCenter: () => ({ x: 400, y: 300 }) },
    } as unknown as CardInsertionOptions);
    return null;
  }
  const shape = { type: "geo", id: "b", parentId: "outside", x: 0, y: 0,
    props: { geo: "rectangle", w: 100, h: 80, text: "Keep </div> editable" } };
  const data = new DataTransfer();
  data.setData("text/plain", "# Title");
  data.setData("text/html", `<meta charset="utf-8"><div data-tldraw>${JSON.stringify({
    type: "application/tldraw", kind: "content", version: 2, data: {
      shapes: [shape, { ...shape, id: "c", type: "arrow", props: { start: { x: 0, y: 0 }, end: { x: 100, y: 80 } } }],
      bindings: [{ type: "arrow", fromId: "c", toId: "b", props: { terminal: "end", normalizedAnchor: { x: 1, y: 0.5 } } }],
    },
  })}</div>`);
  const send = (target: EventTarget = window) =>
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  const input = document.body.appendChild(document.createElement("input"));
  const root = createRoot(document.createElement("div"));
  try {
    flushSync(() => root.render(createElement(Editor)));
    expect(send(input)).toBe(true);
    readonlyRef.current = true;
    expect(send()).toBe(true);
    readonlyRef.current = false;
    expect(send()).toBe(false);
    await committed.promise;
    expect(commitBoard).toHaveBeenCalledTimes(1);
    const next: Board = commitBoard.mock.calls[0]![0];
    expect(next.ink).toHaveLength(4);
    const [box, arrow] = next.ink.slice(2);
    expect(box).toMatchObject({ kind: "rect", label: "Keep </div> editable", x1: 350, y1: 260 });
    expect(box!.id).not.toBe("b");
    expect(arrow).toMatchObject({ endBinding: { targetId: box!.id } });
    expect(restoreSelectionSnapshot).toHaveBeenCalledWith(expect.objectContaining({ ink: new Set([box!.id, arrow!.id]) }));
    data.setData("text/html", "<div data-tldraw>bad</div>");
    expect(send()).toBe(false);
    await toasted.promise;
    expect(showToast).toHaveBeenCalled();
    expect(commitBoard).toHaveBeenCalledTimes(1);
  } finally {
    flushSync(() => root.unmount());
    input.remove();
  }
});

it.each<[string, Record<string, string>, File[], boolean, string[]]>([
  ["plain prose", { "text/plain": "just some words" }, [], false, []],
  ["a tldraw copy as plain text", { "text/plain": "<div data-tldraw>bad</div>" }, [], true, ["toast Invalid tldraw selection"]],
  ["an image file", { "text/plain": "<p>ignored</p>" }, [new File(["x"], "a.png", { type: "image/png" })], true, ["upload a.png"]],
  ["a video file", {}, [new File(["x"], "clip.mp4", { type: "video/mp4" })], true, ["toast Offline — video not uploaded"]],
  ["a Mermaid diagram", { "text/plain": "graph TD\nA-->B" }, [], true, ["commit ink 5", "toast Placed 2 nodes · 1 edges"]],
  ["unsupported Mermaid", { "text/plain": "pie\n\"a\": 1" }, [], true, ["reveal", "toast Offline — card not created"]],
  ["an HTML snippet", { "text/plain": "  <div>Hi</div> " }, [], true, ["reveal", "commit html"]],
  ["Markdown", { "text/plain": "# Title\n\n- one\n- two" }, [], true, ["reveal", "toast Offline — card not created"]],
  ["a diff", { "text/plain": "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b" }, [], true, ["reveal", "toast Offline — card not created"]],
])("routes a paste of %s", async (_, types, files, prevented, effects) => {
  const log: string[] = [];
  let current: Board = { ...board, ink: [], frames: [] };
  const options = {
    client: { online: false, uploadAsset: async (file: File) => (log.push(`upload ${file.name}`), null) },
    worldRef: { current: null },
    readonlyRef: { current: false },
    showToast: (text: string) => log.push(`toast ${text}`),
    stateRef: { current: { loaded: true, present: () => current, commitBoard: (next: Board) => {
      const added = next.cards.length > current.cards.length ? next.cards.at(-1)!.kind : `ink ${next.ink.length}`;
      log.push(`commit ${added}`);
      current = next;
    } } },
    selectionState: { restoreSelectionSnapshot: vi.fn(), setEngaged: vi.fn(), setSelection: vi.fn(), selectionRef: { current: selection } },
    cameraController: {
      cameraRef: { current: { x: 0, y: 0, z: 1 } },
      viewCenter: () => ({ x: 400, y: 300 }),
      viewportWorld: () => view,
      revealFrame: () => log.push("reveal"),
    },
  } as unknown as CardInsertionOptions;
  function Editor() {
    useCardInsertions(options);
    return null;
  }
  const data = new DataTransfer();
  for (const [type, value] of Object.entries(types)) data.setData(type, value);
  for (const file of files) data.items.add(file);
  const root = createRoot(document.createElement("div"));
  try {
    flushSync(() => root.render(createElement(Editor)));
    const event = new ClipboardEvent("paste", { clipboardData: data, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(prevented);
    await vi.waitFor(() => expect(log).toEqual(effects));
  } finally {
    flushSync(() => root.unmount());
  }
});
