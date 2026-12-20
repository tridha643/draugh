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
