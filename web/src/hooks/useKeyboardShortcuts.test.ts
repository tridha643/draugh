// @vitest-environment happy-dom
import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Board, CanvasFrame, Card } from "../types";
import { boardBounds } from "./canvasHelpers";
import { useKeyboardShortcuts, type UseKeyboardShortcutsOptions } from "./useKeyboardShortcuts";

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
