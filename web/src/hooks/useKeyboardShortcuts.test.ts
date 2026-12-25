// @vitest-environment happy-dom
import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Board, CanvasFrame, Card } from "../types";
import { boardBounds } from "./boardBounds";
import type { UseKeyboardShortcutsOptions } from "./keyboardShortcutOptions";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

const card = (id: string, title: string, x: number, y = 60): Card => ({
  id,
  kind: "md",
  title,
  rev: 1,
  frame: { x, y, w: 560, h: 400 },
  order: 0,
});

const frame = (id: string, name: string, x: number, y = 60, w = 800, h = 560): CanvasFrame => ({
  id,
  name,
  x,
  y,
  w,
  h,
});

interface Harness {
  readonly log: string[];
  readonly selectionState: {
    selection: Set<string>;
    inkSelection: Set<string>;
    selectedFrame: string | null;
    engaged: string | null;
  };
  readonly press: (key: string, init?: KeyboardEventInit) => KeyboardEvent;
}

function mountShortcuts(board: Board, opts: { readonly?: boolean } = {}): Harness {
  const log: string[] = [];
  const selectionState = {
    selection: new Set<string>(),
    inkSelection: new Set<string>(),
    selectedFrame: null as string | null,
    engaged: null as string | null,
  };
  const selectionRef = {
    get current() {
      return {
        selection: selectionState.selection,
        inkSelection: selectionState.inkSelection,
        selectedNotes: new Set<string>(),
        selectedFrame: selectionState.selectedFrame,
        selectedEdge: null,
        engaged: selectionState.engaged,
        editingNote: null,
      };
    },
  };
  const focusCardRef = {
    current: (id: string) => {
      selectionState.selection = new Set([id]);
      selectionState.selectedFrame = null;
      log.push(`card:${id}`);
    },
  };
  const focusFrameRef = {
    current: (id: string) => {
      selectionState.selection = new Set();
      selectionState.selectedFrame = id;
      log.push(`frame:${id}`);
    },
  };

  const options = {
    diveId: null,
    stateRef: { current: { present: () => board, undo: vi.fn(), redo: vi.fn() } },
    readonlyRef: { current: opts.readonly === true },
    toolLockedRef: { current: false },
    gestureRef: { current: null },
    abortGestureRef: { current: () => false },
    focusCardRef,
    focusFrameRef,
    chrome: {
      setPopover: vi.fn(),
      setSearchQuery: vi.fn(),
      setOverlay: vi.fn(),
      tidyTreeRef: { current: vi.fn() },
    },
    cameraController: {
      rootRectRef: { current: { left: 0, top: 0, width: 1200, height: 800 } },
      flightBase: () => ({ x: 0, y: 0, z: 1 }),
      glideCamera: vi.fn(),
      fit: vi.fn(),
    },
    selectionState: {
      selectionRef,
      clearAllSelections: () => {
        selectionState.selection = new Set();
        selectionState.inkSelection = new Set();
        selectionState.selectedFrame = null;
        selectionState.engaged = null;
      },
      selectAll: vi.fn(),
      duplicateSelection: vi.fn(),
      onStructure: (action:string) => log.push(action),
      deleteSelection: () => false,
      undoCardDelete: () => false,
      nudge: (dx: number, dy: number) => log.push(`nudge:${dx},${dy}`),
      onReorder: vi.fn(),
    },
    setSpaceHeld: vi.fn(),
    setInstantUi: vi.fn(),
    setToolFromKeyboard: vi.fn(),
    setLock: vi.fn(),
    setDiveId: vi.fn(),
    setHoverCardId: vi.fn(),
    setDrawer: vi.fn(),
    openImagePicker: vi.fn(),
    sendReview: () => log.push("send"),
    preloadCommandPalette: vi.fn(),
  } as unknown as UseKeyboardShortcutsOptions;

  function Host(): ReactElement | null {
    useKeyboardShortcuts(options);
    return null;
  }

  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  flushSync(() => root.render(createElement(Host)));

  const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    flushSync(() => {
      window.dispatchEvent(event);
    });
    return event;
  };

  return { log, selectionState, press };
}

it("sends notes once on Mod+Enter, even when it is held, and never for a viewer", () => {
  const board: Board = { cards: [], frames: [], ink: [], marks: [], edges: [], seq: 1 };
  const viewer = mountShortcuts(board, { readonly: true });
  viewer.press("Enter", { metaKey: true });
  expect(viewer.log).toEqual([]);
  const editor = mountShortcuts(board);
  expect(editor.press("Enter", { metaKey: true }).defaultPrevented).toBe(true);
  editor.press("Enter", { metaKey: true, repeat: true });
  expect(editor.log).toEqual(["send"]);
  editor.press("Enter", { ctrlKey: true });
  expect(editor.log).toEqual(["send", "send"]);
});

it("groups, ungroups and locks a selection with Mod shortcuts only for editors", () => {
  const board: Board = { cards: [], frames: [], ink: [], marks: [], edges: [], seq: 1 };
  const editor = mountShortcuts(board);
  const viewer = mountShortcuts(board, { readonly: true });
  for (const h of [editor, viewer]) h.selectionState.inkSelection = new Set(["a", "b"]);
  editor.press("g", { metaKey: true });
  editor.press("G", { ctrlKey: true, shiftKey: true });
  editor.press("L", { metaKey: true, shiftKey: true });
  expect(editor.log).toEqual(["group", "ungroup", "lock"]);
  expect(viewer.log).toEqual([]);
});

describe("Space and Enter on a focused button", () => {
  const board: Board = { cards: [card("a", "A", 0)], frames: [], ink: [], marks: [], edges: [], seq: 1 };

  function focusedButton() {
    const harness = mountShortcuts(board);
    harness.selectionState.selection = new Set(["a"]);
    const button = document.createElement("button");
    roots[roots.length - 1]?.el.append(button);
    const pressed = (key: string, code: string): boolean => {
      const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      return !event.defaultPrevented;
    };
    return { button, pressed };
  }

  it("presses a button the keyboard moved to", () => {
    const { button, pressed } = focusedButton();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    button.focus();
    expect(pressed(" ", "Space")).toBe(true);
    expect(pressed("Enter", "Enter")).toBe(true);
  });

  it("still pans and opens the selected card after a button was clicked", () => {
    const { button, pressed } = focusedButton();
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button.focus();
    expect(pressed(" ", "Space")).toBe(false);
    expect(pressed("Enter", "Enter")).toBe(false);
  });

  it("presses a menu item that took focus after a click opened the menu", () => {
    const { button, pressed } = focusedButton();
    const opener = document.createElement("button");
    button.before(opener);
    opener.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button.focus();
    expect(pressed("Enter", "Enter")).toBe(true);
  });

  it("pans from a focused tool that is already armed", () => {
    const { button, pressed } = focusedButton();
    const slot = document.createElement("span");
    slot.dataset.dockTool = "arrow";
    button.replaceWith(slot);
    slot.append(button);
    expect(pressed(" ", "Space")).toBe(true);
    button.dataset.active = "true";
    expect(pressed(" ", "Space")).toBe(false);
  });

  it("hands the keys back to buttons once Tab moves on from a click", () => {
    const { button, pressed } = focusedButton();
    window.dispatchEvent(new MouseEvent("mousedown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    button.focus();
    expect(pressed(" ", "Space")).toBe(true);
  });
});

describe("useKeyboardShortcuts Excalidraw frame navigation", () => {
  it("steps forward and backward across Excalidraw frames, agent frames, and cards", () => {
    const board: Board = {
      cards: [card("c1", "01 · Overview", 40, 60)],
      frames: [frame("fr-2", "02 · Request flow", 720, 60)],
      primitives: [
        {
          id: "p3",
          kind: "frame",
          x: 1640,
          y: 60,
          w: 800,
          h: 560,
          text: "03 · Storage",
          color: "#2f3cff",
        },
      ],
      edges: [],
      marks: [],
      ink: [],
      seq: 1,
    };

    const h = mountShortcuts(board);
    expect(h.press("ArrowRight").defaultPrevented).toBe(true);
    expect(h.press("ArrowRight").defaultPrevented).toBe(true);
    expect(h.press("ArrowRight").defaultPrevented).toBe(true);
    expect(h.press("ArrowLeft").defaultPrevented).toBe(true);
    expect(h.press("ArrowLeft").defaultPrevented).toBe(true);
    expect(h.log).toEqual([
      "card:c1",
      "frame:fr-2",
      "frame:agent-p3",
      "frame:fr-2",
      "card:c1",
    ]);
  });

  it("navigates pure Excalidraw frame boards in read-only mode too", () => {
    const board: Board = {
      cards: [],
      frames: [frame("fr-1", "01 · Context", 40, 60), frame("fr-2", "02 · Pipeline", 960, 60)],
      edges: [],
      marks: [],
      ink: [],
      seq: 1,
    };

    const h = mountShortcuts(board, { readonly: true });
    h.press("ArrowRight");
    h.press("ArrowRight");
    h.press("ArrowLeft");
    expect(h.log).toEqual(["frame:fr-1", "frame:fr-2", "frame:fr-1"]);
  });

  it("still nudges selected ink shapes instead of stepping frames", () => {
    const board: Board = {
      cards: [],
      frames: [frame("fr-1", "01 · Context", 40, 60), frame("fr-2", "02 · Pipeline", 960, 60)],
      edges: [],
      marks: [],
      ink: [{ id: "sh-1", seed: 1, kind: "rect", x1: 80, y1: 100, x2: 240, y2: 180 }],
      seq: 1,
    };

    const h = mountShortcuts(board);
    h.selectionState.inkSelection = new Set(["sh-1"]);
    expect(h.press("ArrowRight").defaultPrevented).toBe(true);
    expect(h.log).toEqual(["nudge:1,0"]);
  });
});

describe("boardBounds", () => {
  it("includes canvas frames and agent primitives on Excalidraw-only boards", () => {
    const board: Board = {
      cards: [],
      frames: [frame("fr-1", "01 · Layer", 100, 200, 800, 560)],
      primitives: [
        { id: "p1", kind: "frame", x: 1020, y: 200, w: 800, h: 560, text: "02 · Agent", color: "#2f3cff" },
      ],
      edges: [],
      marks: [],
      ink: [],
      seq: 1,
    };
    expect(boardBounds(board)).toEqual({ x: 100, y: 200, w: 1720, h: 560 });
  });
});

describe("keydown routing", () => {
  interface Setup {
    readonly readonly?: boolean;
    readonly cards?: readonly string[];
    readonly ink?: readonly string[];
    readonly frame?: string;
    readonly gesture?: boolean;
    readonly aborts?: boolean;
    readonly deletes?: boolean;
    readonly undoesDelete?: boolean;
    readonly target?: "textarea" | "select";
    readonly modal?: boolean;
  }

  function route(key: string, init: KeyboardEventInit = {}, setup: Setup = {}): string {
    const calls: string[] = [];
    const rec = (name: string, result?: unknown) => (arg?: unknown) => {
      calls.push(arg === undefined ? name : `${name}(${JSON.stringify(arg) ?? "fn"})`);
      return result;
    };
    const board: Board = {
      cards: [card("c1", "C1", 40), card("c2", "C2", 900)],
      frames: [frame("fr", "F", 40, 900)],
      ink: [],
      marks: [],
      edges: [],
      seq: 1,
    };
    const options = {
      diveId: null,
      stateRef: { current: { present: () => board, undo: rec("undo"), redo: rec("redo") } },
      readonlyRef: { current: setup.readonly === true },
      toolLockedRef: { current: false },
      gestureRef: { current: setup.gesture ? { kind: "move" } : null },
      abortGestureRef: { current: rec("abortGesture", setup.aborts === true) },
      focusCardRef: { current: rec("focusCard") },
      fitSelection: rec("fitSelection", true),
      focusFrameRef: { current: rec("focusFrame") },
      chrome: {
        setPopover: rec("setPopover"),
        setSearchQuery: rec("setSearchQuery"),
        setOverlay: rec("setOverlay"),
        tidyTreeRef: { current: rec("tidyTree") },
      },
      cameraController: {
        rootRectRef: { current: { left: 0, top: 0, width: 1200, height: 800 } },
        flightBase: () => ({ x: 0, y: 0, z: 1 }),
        glideCamera: rec("glideCamera"),
        fit: rec("fit"),
      },
      selectionState: {
        selectionRef: {
          current: {
            selection: new Set(setup.cards ?? []),
            inkSelection: new Set(setup.ink ?? []),
            selectedNotes: new Set<string>(),
            selectedFrame: setup.frame ?? null,
            selectedEdge: null,
            engaged: null,
            editingNote: null,
          },
        },
        clearAllSelections: rec("clearAllSelections"),
        selectAll: rec("selectAll"),
        duplicateSelection: rec("duplicateSelection"),
        onStructure: rec("onStructure"),
        deleteSelection: rec("deleteSelection", setup.deletes === true),
        undoCardDelete: rec("undoCardDelete", setup.undoesDelete === true),
        nudge: (dx: number, dy: number) => calls.push(`nudge(${dx},${dy})`),
        onReorder: rec("onReorder"),
      },
      setSpaceHeld: rec("setSpaceHeld"),
      setInstantUi: rec("setInstantUi"),
      setToolFromKeyboard: rec("setToolFromKeyboard"),
      setLock: rec("setLock"),
      setDiveId: rec("setDiveId"),
      setHoverCardId: rec("setHoverCardId"),
      setDrawer: rec("setDrawer"),
      openImagePicker: rec("openImagePicker"),
      preloadCommandPalette: rec("preloadCommandPalette"),
    } as unknown as UseKeyboardShortcutsOptions;
    function Host(): ReactElement | null {
      useKeyboardShortcuts(options);
      return null;
    }
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    roots.push({ root, el });
    flushSync(() => root.render(createElement(Host)));
    if (setup.modal) el.appendChild(document.createElement("dialog")).showModal();
    const target = setup.target ? el.appendChild(document.createElement(setup.target)) : window;
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    let laterListener = false;
    const later = () => (laterListener = true);
    window.addEventListener("keydown", later);
    flushSync(() => target.dispatchEvent(event));
    window.removeEventListener("keydown", later);
    const flags = `${event.defaultPrevented ? "prevented" : "open"}${laterListener ? "" : " stopped"}`;
    return `${flags}: ${calls.filter((c) => c !== "abortGesture").join(" ")}`;
  }

  it.each<[string, KeyboardEventInit, Setup, string]>([
    ["Delete", {}, { modal: true, cards: ["c1"], deletes: true }, "open: "],
    ["z", { ctrlKey: true }, { modal: true }, "open: "],
    ["Escape", {}, { modal: true, aborts: true }, "open: "],
    ["k", { metaKey: true }, { modal: true }, "open: "],
    ["Escape", {}, { aborts: true }, "prevented stopped: "],
    ["Escape", {}, {}, "prevented: setPopover(null) setSearchQuery(\"\") setHoverCardId(null) clearAllSelections({\"includeEngaged\":true}) setToolFromKeyboard(\"select\")"],
    ["Escape", {}, { readonly: true }, "prevented: setPopover(null) setSearchQuery(\"\") setHoverCardId(null) clearAllSelections({\"includeEngaged\":true})"],
    ["=", { metaKey: true }, {}, "prevented: glideCamera({\"x\":-150,\"y\":-100,\"z\":1.25})"],
    ["-", { ctrlKey: true }, { target: "textarea" }, "prevented: glideCamera({\"x\":120,\"y\":80,\"z\":0.8})"],
    ["0", { metaKey: true }, {}, "prevented: glideCamera({\"x\":0,\"y\":0,\"z\":1})"],
    ["k", { metaKey: true }, { target: "textarea" }, "prevented: preloadCommandPalette setOverlay(fn)"],
    ["k", { metaKey: true }, { readonly: true }, "prevented: preloadCommandPalette setOverlay(fn)"],
    ["?", {}, {}, "prevented: setOverlay(\"shortcuts\")"],
    ["?", {}, { readonly: true }, "prevented: setOverlay(\"shortcuts\")"],
    ["/", {}, {}, "prevented: setPopover(\"search\")"],
    ["!", { shiftKey: true, code: "Digit1" }, {}, "prevented: fit"],
    ["@", { shiftKey: true, code: "Digit2" }, { cards: ["c1"] }, "prevented: fitSelection"],
    ["2", { shiftKey: true, code: "Digit2" }, { readonly: true, frame: "fr" }, "prevented: fitSelection"],
    ["@", { shiftKey: true, code: "Digit2" }, { target: "textarea", cards: ["c1"] }, "open: "],
    ["@", { shiftKey: true, code: "Digit2" }, { target: "select", cards: ["c1"] }, "open: "],
    ["@", { shiftKey: true, code: "Digit2", isComposing: true }, { cards: ["c1"] }, "open: "],
    ["@", { shiftKey: true, code: "Digit2", altKey: true }, { cards: ["c1"] }, "open: "],
    ["@", { shiftKey: true, code: "Digit2", ctrlKey: true }, { cards: ["c1"] }, "open: "],
    ["2", { code: "Digit2" }, {}, 'open: setToolFromKeyboard("rect")'],
    ["Enter", {}, { cards: ["c1"] }, "prevented: setDiveId(\"c1\")"],
    ["Enter", {}, { cards: ["c1", "c2"] }, "open: "],
    ["Enter", {}, { cards: ["c1"], ink: ["s"] }, "open: "],
    ["ArrowRight", {}, {}, "prevented: focusCard(\"c1\")"],
    ["ArrowRight", {}, { cards: ["c1"] }, "prevented: focusCard(\"c2\")"],
    ["ArrowDown", {}, { frame: "fr" }, "open: "],
    ["ArrowRight", {}, { ink: ["s"] }, "prevented: nudge(1,0)"],
    ["ArrowRight", { shiftKey: true }, { ink: ["s"] }, "prevented: nudge(10,0)"],
    ["ArrowRight", { shiftKey: true }, { cards: ["c1"] }, "prevented: nudge(10,0)"],
    ["ArrowRight", {}, { ink: ["s"], gesture: true }, "open: "],
    ["ArrowRight", { altKey: true }, { ink: ["s"] }, "open: "],
    ["ArrowLeft", { altKey: true }, { cards: ["c2"] }, "open: "],
    ["x", {}, { target: "textarea" }, "open: "],
    ["z", { metaKey: true }, {}, "prevented: setInstantUi(true) undoCardDelete undo"],
    ["z", { metaKey: true }, { undoesDelete: true }, "prevented: setInstantUi(true) undoCardDelete"],
    ["Z", { metaKey: true, shiftKey: true }, {}, "prevented: setInstantUi(true) redo"],
    ["y", { ctrlKey: true }, {}, "prevented: setInstantUi(true) redo"],
    ["z", { metaKey: true }, { readonly: true }, "open: "],
    ["a", { metaKey: true }, {}, "prevented: selectAll"],
    ["a", { metaKey: true, shiftKey: true }, {}, "open: "],
    ["H", { metaKey: true, shiftKey: true }, {}, "prevented: setDrawer(fn)"],
    ["h", { metaKey: true }, {}, "open: "],
    ["g", { metaKey: true }, {}, "open: "],
    ["g", { metaKey: true }, { ink: ["s"], gesture: true }, "open: "],
    ["g", { metaKey: true, altKey: true }, { ink: ["s"] }, "open: "],
    ["l", { metaKey: true }, { frame: "fr" }, "open: "],
    ["L", { metaKey: true, shiftKey: true }, { frame: "fr" }, "prevented: onStructure(\"lock\")"],
    ["d", { ctrlKey: true }, {}, "prevented: duplicateSelection"],
    ["d", { ctrlKey: true, altKey: true }, {}, "open: "],
    [" ", { code: "Space" }, {}, "prevented: setSpaceHeld(true)"],
    [" ", { code: "Space" }, { readonly: true }, "open: "],
    ["Backspace", {}, { deletes: true }, "prevented: deleteSelection"],
    ["Delete", {}, {}, "open: deleteSelection"],
    ["]", {}, { ink: ["s"] }, "prevented: onReorder(\"forward\")"],
    ["[", {}, { ink: ["s"] }, "prevented: onReorder(\"backward\")"],
    ["[", {}, {}, "open: "],
    ["q", {}, {}, "open: setInstantUi(true) setLock(true)"],
    ["9", {}, {}, "open: openImagePicker"],
    ["r", {}, {}, "open: setToolFromKeyboard(\"rect\")"],
    ["r", {}, { readonly: true }, "open: "],
    ["r", { altKey: true }, {}, "open: "],
    ["X", { shiftKey: true, code: "KeyX" }, {}, "open: setToolFromKeyboard(\"autoshape\")"],
    ["L", { shiftKey: true, code: "KeyL" }, {}, "prevented: tidyTree"],
    ["R", { shiftKey: true, code: "KeyR" }, {}, "open: "],
    ["w", {}, {}, "open: "],
  ])("%s %j %j", (key, init, setup, expected) => {
    expect(route(key, init, setup)).toBe(expected);
  });
});
