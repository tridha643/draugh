// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SelectionToolbar } from "./SelectionToolbar";

it("keeps the original three font buttons and adds tldraw handwriting", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onStyle = vi.fn();
  const toolbar = createElement(SelectionToolbar, {
    anchor: { x: 0, y: 20, w: 55, h: 25 },
    cardCount: 0,
    shapes: [{ kind: "text", id: "label", seed: 1, x: 0, y: 20, text: "Queue", size: 20 }],
    onStyle,
  });
  try {
    flushSync(() => root.render(toolbar));
    const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="Font family"] button');
    expect(Array.from(buttons, (b) => b.getAttribute("aria-label"))).toEqual([
      "Excalifont font",
      "Sans font",
      "Mono font",
      "Shantell Sans Informal font",
      "IBM Plex Serif font",
    ]);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    for (const button of buttons) button.click();
    expect(onStyle.mock.calls.map(([patch]) => patch.fontFamily)).toEqual([
      "excalidraw",
      "sans",
      "mono",
      "tldraw",
      "serif",
    ]);
  } finally {
    root.unmount();
  }
});

it("offers the dashed stroke for shapes, lines, and card connections", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onArrowStyle = vi.fn();
  const onEdgeLook = vi.fn();
  const anchor = { x: 0, y: 20, w: 100, h: 60 };
  const dashed = () => host.querySelector<HTMLButtonElement>('button[aria-label="Dashed"]')!;
  const flow = () => host.querySelector<HTMLButtonElement>('button[aria-label="Flow"]');
  try {
    for (const kind of ["line", "cloud", "rect"] as const) {
      const shape = { id: "a", seed: 1, kind, x1: 0, y1: 0, x2: 100, y2: 60, strokeStyle: "dashed" as const };
      flushSync(() =>
        root.render(createElement(SelectionToolbar, { anchor, cardCount: 0, shapes: [shape], onArrowStyle })),
      );
      expect(dashed().getAttribute("aria-pressed")).toBe("true");
      dashed().click();
      if (kind === "line") flow()!.click();
      else expect(flow()).toBeNull();
    }
    expect(onArrowStyle.mock.calls).toEqual([["dashed"], ["flow"], ["dashed"], ["dashed"]]);
    flushSync(() =>
      root.render(createElement(SelectionToolbar, { anchor, cardCount: 0, shapes: [], edge: { style: "flow" }, onEdgeLook })),
    );
    expect(flow()!.getAttribute("aria-pressed")).toBe("true");
    flow()!.click();
    expect(onEdgeLook).toHaveBeenCalledWith({ style: "flow" });
    dashed().click();
    expect(onEdgeLook).toHaveBeenCalledWith({ style: "dashed" });
  } finally {
    root.unmount();
  }
});

it("exposes line ends, palette, and inline formatting in More styles", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onStyle = vi.fn();
  const shape = { id: "a", seed: 1, kind: "arrow" as const, x1: 0, y1: 0, x2: 180, y2: 30, label: "Start here" };
  const toolbar = createElement(SelectionToolbar, {
    anchor: { x: 0, y: 20, w: 180, h: 30 },
    cardCount: 0,
    shapes: [shape],
    onStyle,
    onArrowStyle: vi.fn(),
  });
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  try {
    flushSync(() => root.render(toolbar));
    expect(button("No outline")).toBeNull();
    expect(button("Dotted")).not.toBeNull();
    expect(button("Flow")).not.toBeNull();
    flushSync(() => button("More styles").click());
    for (const [name, value] of [
      ["Start", "diamond"],
      ["End", "dot"],
      ["Align", "end"],
    ] as const) {
      const control = host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
      control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    }
    button("blue ink").click();
    host.querySelector("textarea")!.setSelectionRange(6, 10);
    button("bold").click();
    expect(onStyle.mock.calls).toEqual([
      [{ arrowheadStart: "diamond" }],
      [{ arrowheadEnd: "dot" }],
      [{ align: "end" }],
      [{ color: "#4465e9" }],
      [{ richText: [{ text: "Start " }, { text: "here", bold: true }] }],
    ]);
  } finally {
    root.unmount();
  }
});

/** Each control group in order: its aria-label (or "-") and its buttons' labels, pressed ones starred. */
function groupsOf(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll(".rig-tb__controls > *"), (group) => {
    const buttons = Array.from(group.querySelectorAll("button"), (b) => `${b.getAttribute("aria-label")}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
    return `${group.getAttribute("aria-label") ?? "-"}: ${buttons.join(", ")}`;
  });
}

it("shows each selection's control groups in a fixed order", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const anchor = { x: 0, y: 20, w: 100, h: 60 };
  const rect = { id: "r", seed: 1, kind: "rect" as const, x1: 0, y1: 0, x2: 50, y2: 40, fillStyle: "hachure" as const, color: "#f43f5e", groupId: "g" };
  const label = { id: "t", seed: 2, kind: "text" as const, x: 0, y: 0, text: "Q", size: 20, color: "#f43f5e", opacity: 0.6, groupId: "g" };
  const line = { id: "l", seed: 3, kind: "line" as const, x1: 0, y1: 0, x2: 50, y2: 40, routing: "elbow" as const };
  const all = {
    onStyle: vi.fn(), onAlign: vi.fn(), onDistribute: vi.fn(), onReorder: vi.fn(), onAsk: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn(),
    onRouting: vi.fn(), onArrowStyle: vi.fn(), onEdgeLook: vi.fn(), onNoteTone: vi.fn(), onResolve: vi.fn(), onStructure: vi.fn(),
  };
  const render = (props: Partial<Parameters<typeof SelectionToolbar>[0]>): string[] => {
    flushSync(() => root.render(createElement(SelectionToolbar, { anchor, cardCount: 0, shapes: [], ...props })));
    return groupsOf(host);
  };
  try {
    expect(render({ shapes: [rect, label], cardCount: 1, grouped: true, ...all })).toEqual([
      "-: Ask about selection",
      "Stroke style: Clean, Sketchy*, Dashed, Dotted, No outline",
      "Font family: Excalifont font*, Sans font, Mono font, Shantell Sans Informal font, IBM Plex Serif font",
      "Stroke color: Crimson stroke*, Cobalt stroke, Ink stroke, Soft stroke, Amber stroke",
      "Stroke width: Thin stroke, Medium stroke*, Bold stroke",
      "-: More styles, Fill: hachure, Opacity mixed",
      "Align: Align left, Align center horizontally, Align right, Align top, Align center vertically, Align bottom, Distribute horizontally, Distribute vertically",
      "Structure: Ungroup, Lock",
      "Arrange: Send backward, Bring forward, Duplicate, Delete",
    ]);
    expect(render({ shapes: [line], ...all })).toEqual([
      "-: Ask about selection",
      "Stroke style: Clean, Sketchy*, Dashed, Dotted, Flow",
      "Line routing: Straight, Curved, Elbow*",
      "Stroke color: Crimson stroke, Cobalt stroke, Ink stroke*, Soft stroke, Amber stroke",
      "Stroke width: Thin stroke, Medium stroke*, Bold stroke",
      "-: More styles, Opacity 100%",
      "Structure: Lock",
      "Arrange: Send backward, Bring forward, Duplicate, Delete",
    ]);
    expect(render({ shapes: [rect, rect], locked: true, frame: true, ...all })).toEqual(["-: Ask about selection", "Structure: Unlock"]);
    expect(render({ frame: true, clip: true, onStructure: all.onStructure, onDelete: all.onDelete })).toEqual([
      "Structure: Clip frame contents*, Lock",
      "Arrange: Delete",
    ]);
    expect(render({ cardCount: 2, onAlign: all.onAlign, onDistribute: all.onDistribute })).toEqual([
      "Align: Align left, Align center horizontally, Align right, Align top, Align center vertically, Align bottom",
    ]);
    expect(render({ shapes: [rect], edge: { routing: "elbow" }, ...all })).toEqual([
      "Stroke style: Clean*, Sketchy, Dashed, Dotted, Flow",
      "Line routing: Straight, Curved, Elbow*",
      "Stroke color: Crimson stroke, Cobalt stroke, Ink stroke*, Soft stroke, Amber stroke",
      "Arrange: Delete",
      "-: Ask about selection",
      "Structure: Lock",
    ]);
    expect(render({ edge: {}, onEdgeLook: all.onEdgeLook })).toHaveLength(3);
    expect(render({ note: { tone: undefined }, onNoteTone: all.onNoteTone, onResolve: all.onResolve })).toEqual([
      "Note color: Paper note, Butter note, Rose note, Mist note, Sage note",
      "Note: Resolve",
    ]);
    expect(render({ note: { tone: undefined }, onNoteTone: all.onNoteTone })).toHaveLength(1);
    expect(render({ shapes: [rect], onDuplicate: all.onDuplicate })).toEqual(["Arrange: Duplicate"]);
    expect(render({ onDelete: all.onDelete })).toEqual([]);
    expect(host.querySelector(".rig-tb")).toBeNull();
  } finally {
    root.unmount();
  }
});

it("re-renders only when a compared prop changes, and never between two mid-gesture frames", () => {
  const { compare } = SelectionToolbar as unknown as { compare: (a: object, b: object) => boolean };
  const onStyle = vi.fn();
  const base = { anchor: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 5, h: 6 }, cardCount: 1, shapes: [], note: { tone: "blue" as const }, onStyle };
  expect(compare(base, { ...base, anchor: { ...base.anchor }, viewport: { ...base.viewport }, note: { ...base.note } })).toBe(true);
  expect(compare(base, { ...base, onStyle: vi.fn(), interacting: true })).toBe(false);
  expect(compare({ ...base, interacting: true }, { ...base, onStyle: vi.fn(), cardCount: 9, interacting: true })).toBe(true);
  const changes: Record<string, unknown>[] = [
    { anchor: { ...base.anchor, x: 9 } }, { anchor: { ...base.anchor, y: 9 } }, { anchor: { ...base.anchor, w: 9 } }, { anchor: { ...base.anchor, h: 9 } },
    { viewport: { w: 9, h: 6 } }, { viewport: { w: 5, h: 9 } }, { viewport: undefined }, { note: undefined }, { note: { tone: undefined } },
    { cardCount: 2 }, { chromePx: 1 }, { interacting: true }, { shapes: [] }, { edge: {} }, { locked: true }, { grouped: true }, { clip: false }, { frame: true },
    ...["onStyle", "onAlign", "onDistribute", "onReorder", "onAsk", "onDuplicate", "onDelete", "onRouting", "onArrowStyle", "onEdgeLook", "onNoteTone", "onResolve", "onStructure"].map((k) => ({ [k]: vi.fn() })),
  ];
  for (const change of changes) expect([change, compare(base, { ...base, ...change })]).toEqual([change, false]);
});
