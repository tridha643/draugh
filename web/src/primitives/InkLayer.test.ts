// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import rough from "roughjs";
import { hitTestInkShape, nudgeSelection, shapeBounds, translateShape } from "../engine/rigging";
import { resolveBindings } from "../engine/snap";
import type { Board, InkShape } from "../types";
import { ActiveInkOverlay, type ActiveInkOverlayHandle, InkShapeView, inkRotateTransform, strokePath } from "./InkLayer";

function renderShape(shape: InkShape): SVGElement {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement("svg", null, createElement(InkShapeView, { shape }))));
    return host.querySelector<SVGElement>(`[data-ink-id="${shape.id}"]`)!;
  } finally {
    root.unmount();
  }
}

describe("InkShapeView local-coordinate translation", () => {
  it("reuses cached roughjs paths when nudging shapes without regenerating geometry", () => {
    const shapes: InkShape[] = [
      { id: "r", seed: 7001, kind: "rect", x1: 20, y1: 30, x2: 160, y2: 110, fillStyle: "hachure", label: "Box" },
      { id: "e", seed: 7002, kind: "ellipse", x1: 200, y1: 40, x2: 320, y2: 120, fillStyle: "cross-hatch" },
      { id: "t", seed: 7003, kind: "triangle", x1: 360, y1: 40, x2: 460, y2: 140, fillStyle: "pattern", strokeStyle: "sketchy" },
      {
        id: "a",
        seed: 7004,
        kind: "arrow",
        x1: 50,
        y1: 200,
        x2: 240,
        y2: 260,
        routing: "curved",
        curve: { x: 145, y: 160 },
        arrowheadStart: "dot",
        arrowheadEnd: "arrow",
        label: "Flow",
      },
    ];

    const initial = shapes.map((shape) => {
      const el = renderShape(shape);
      return {
        paths: [...el.querySelectorAll("path")].map((p) => p.getAttribute("d")),
        translate: el.firstElementChild?.firstElementChild?.getAttribute("transform"),
      };
    });

    const prototype = Object.getPrototypeOf(rough.generator());
    const spies = ["rectangle", "polygon", "ellipse", "path"].map((method) => vi.spyOn(prototype, method));
    try {
      const moved = shapes.map((s) => translateShape(s, 35, -15));
      moved.forEach((shape, i) => {
        const el = renderShape(shape);
        expect([...el.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(initial[i]!.paths);
        const translated = el.firstElementChild?.firstElementChild?.getAttribute("transform");
        expect(translated).toBeTruthy();
        expect(translated).not.toBe(initial[i]!.translate);
      });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("renders translated strokes with exact pressure-sensitive outline, rotation, and hit behavior", () => {
    const stroke: Extract<InkShape, { kind: "stroke" }> = {
      id: "s-press",
      seed: 8001,
      kind: "stroke",
      size: 6,
      rotation: Math.PI / 4,
      points: [
        [100, 120, 0.2],
        [120, 130, 0.9],
        [150, 125, 0.4],
      ],
    };
    const moved = translateShape(stroke, 40, -25);
    const el0 = renderShape(stroke);
    const el1 = renderShape(moved);

    const path0 = el0.querySelector("path")!;
    const path1 = el1.querySelector("path")!;
    // Same local outline path reused across translation, with SVG translate updated and world rotation preserved.
    expect(path1.getAttribute("d")).toBe(path0.getAttribute("d"));
    expect(path0.getAttribute("transform")).toBe("translate(100 120)");
    expect(path1.getAttribute("transform")).toBe("translate(140 95)");
    expect(el0.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(stroke));
    expect(el1.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(moved));

    // Pressure changes regenerate a distinct outline rather than serving the cached one.
    const flatPressure: typeof stroke = {
      ...moved,
      points: moved.points.map(([x, y]) => [x, y, 0.5] as const),
    };
    expect(renderShape(flatPressure).querySelector("path")!.getAttribute("d")).not.toBe(path1.getAttribute("d"));
    expect(path0.getAttribute("d")).toBe(
      strokePath(
        [
          [0, 0, 0.2],
          [20, 10, 0.9],
          [50, 5, 0.4],
        ],
        6,
      ),
    );

    // Hit testing and bounds still operate in world coordinates.
    const bounds0 = shapeBounds(stroke);
    const bounds1 = shapeBounds(moved);
    expect(bounds1).toEqual({ x: bounds0.x + 40, y: bounds0.y - 25, w: bounds0.w, h: bounds0.h });
    expect(hitTestInkShape(moved, { x: bounds1.x + bounds1.w / 2, y: bounds1.y + bounds1.h / 2 }, 4)).toBe(true);
    expect(hitTestInkShape(moved, { x: bounds0.x, y: bounds0.y }, 2)).toBe(false);
  });

  it("keeps rotated labels in world coordinates outside the path translation group", () => {
    const box: Extract<InkShape, { x1: number }> = {
      id: "rot-box",
      seed: 8002,
      kind: "rect",
      x1: 100,
      y1: 200,
      x2: 240,
      y2: 280,
      rotation: Math.PI / 6,
      label: "Node",
    };
    const moved = translateShape(box, 25, 15);
    const el0 = renderShape(box);
    const el1 = renderShape(moved);

    expect(el0.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(box));
    expect(el1.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(moved));
    expect(el0.firstElementChild?.firstElementChild?.getAttribute("transform")).toBe("translate(100 200)");
    expect(el1.firstElementChild?.firstElementChild?.getAttribute("transform")).toBe("translate(125 215)");
    expect(el0.querySelector("text")?.getAttribute("x")).toBe("170");
    expect(el1.querySelector("text")?.getAttribute("x")).toBe("195");
    // Text is a sibling of the translated path group, not translated twice.
    expect(el1.firstElementChild?.firstElementChild?.querySelector("text")).toBeNull();
  });

  it("handles bound arrows when both endpoints translate together vs when only one target moves", () => {
    const boxA: Extract<InkShape, { x1: number }> = { id: "b1", seed: 8010, kind: "rect", x1: 0, y1: 0, x2: 100, y2: 60 };
    const boxB: Extract<InkShape, { x1: number }> = { id: "b2", seed: 8011, kind: "rect", x1: 220, y1: 0, x2: 320, y2: 60 };
    const arrow: Extract<InkShape, { x1: number }> = {
      id: "arr",
      seed: 8012,
      kind: "arrow",
      x1: 100,
      y1: 30,
      x2: 220,
      y2: 30,
      strokeStyle: "smooth",
      arrowheadEnd: "triangle",
      startBinding: { targetKind: "shape", targetId: "b1", anchor: "e" },
      endBinding: { targetKind: "shape", targetId: "b2", anchor: "w" },
    };
    const board: Board = { cards: [], frames: [], edges: [], marks: [], ink: [boxA, boxB, arrow], seq: 1 };

    const initialSvg = renderToStaticMarkup(createElement(InkShapeView, { shape: arrow }));
    const initialPaths = initialSvg.match(/d="[^"]+"/g);

    // Nudging all three together translates the arrow identically and reuses its local path.
    const both = nudgeSelection(board.cards, board.ink, new Set(), new Set(["b1", "b2", "arr"]), 50, 20);
    const resolvedBoth = resolveBindings({ ...board, ink: both.shapes });
    const movedArrow = resolvedBoth.ink.find((s) => s.id === "arr")!;
    const movedSvg = renderToStaticMarkup(createElement(InkShapeView, { shape: movedArrow }));
    expect(movedSvg.match(/d="[^"]+"/g)).toEqual(initialPaths);
    expect(movedSvg).toContain('transform="translate(150 50)"');

    // Moving only the destination box stretches the arrow and updates its local path.
    const one = nudgeSelection(board.cards, board.ink, new Set(), new Set(["b2"]), 80, 0);
    const resolvedOne = resolveBindings({ ...board, ink: one.shapes });
    const stretchedArrow = resolvedOne.ink.find((s) => s.id === "arr")!;
    const stretchedSvg = renderToStaticMarkup(createElement(InkShapeView, { shape: stretchedArrow }));
    expect(stretchedSvg.match(/d="[^"]+"/g)).not.toEqual(initialPaths);
  });

  it("matches local paths and clears SVG transforms cleanly on ActiveInkOverlay", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const ref = createRef<ActiveInkOverlayHandle>();
    const rect: Extract<InkShape, { x1: number }> = {
      id: "d1",
      seed: 8020,
      kind: "rect",
      x1: 40,
      y1: 50,
      x2: 140,
      y2: 110,
      fillStyle: "hachure",
      label: "Draft",
    };
    const stroke: Extract<InkShape, { kind: "stroke" }> = {
      id: "d2",
      seed: 8021,
      kind: "stroke",
      size: 5,
      points: [
        [30, 60, 0.5],
        [70, 90, 0.5],
      ],
    };
    try {
      flushSync(() => root.render(createElement(ActiveInkOverlay, { ref })));
      ref.current!.setDraft(rect);
      const roughGroup = host.querySelector<SVGGElement>(".layer--ink-draft > g:last-child")!;
      expect(roughGroup.getAttribute("transform")).toBe("translate(40 50)");
      const committedPaths = [...renderShape(rect).querySelectorAll("path")].map((p) => p.getAttribute("d"));
      const draftPaths = [...roughGroup.querySelectorAll("path")]
        .filter((p) => p.style.display !== "none")
        .map((p) => p.getAttribute("d"));
      expect(draftPaths).toEqual(committedPaths);

      ref.current!.setDraft(stroke);
      const strokeEl = host.querySelector<SVGPathElement>(".layer--ink-draft > path")!;
      expect(strokeEl.getAttribute("transform")).toBe("translate(30 60)");
      expect(roughGroup.getAttribute("transform")).toBeNull();

      ref.current!.setDraft(null);
      expect(strokeEl.getAttribute("transform")).toBeNull();

      ref.current!.setPreviewShapes([rect]);
      const previewGroup = host.querySelector<SVGGElement>(".layer--ink-draft > g:first-child")!;
      const previewPathGroup = previewGroup.firstElementChild?.firstElementChild?.firstElementChild;
      expect(previewPathGroup?.getAttribute("transform")).toBe("translate(40 50)");
      expect(previewGroup.querySelector("text")?.getAttribute("x")).toBe("90");

      ref.current!.setPreviewShapes([{ id: "txt", seed: 1, kind: "text", x: 10, y: 20, size: 16, text: "Hi" }]);
      expect(previewPathGroup?.getAttribute("transform")).toBeNull();
      expect(previewGroup.querySelector("text")?.textContent).toBe("Hi");
    } finally {
      root.unmount();
    }
  });
});
