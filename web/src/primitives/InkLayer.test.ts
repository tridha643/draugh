// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RoughGenerator } from "roughjs/bin/generator.js";
import { nudgeSelection, translateShape } from "../engine/translateSelection";
import { hitTestInkShape } from "../engine/inkHitTest";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { resolveBindings } from "../engine/followBindings";
import type { Board, InkShape } from "../types";
import { ActiveInkOverlay, type ActiveInkOverlayHandle } from "./ActiveInkOverlay";
import { AgentInkLayer, InkLayer } from "./InkLayer";
import { InkShapeView, inkRotateTransform } from "./InkShapeView";
import { ROUGH_STYLE } from "./roughInkPaths";
import { strokePath } from "./inkStrokePath";

it.each([
  { safari: true, touch: false },
  { safari: false, touch: true },
  { safari: false, touch: false },
])("keeps both ink layers small in Safari and on touch screens only: %o", ({ safari, touch }) => {
  const small = safari || touch;
  if (safari) vi.stubGlobal("GestureEvent", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: touch }));
  try {
    const layers = [
      createElement(InkLayer, { ink: [], marks: [], targets: () => null }),
      createElement(AgentInkLayer, { primitives: [] }),
    ];
    for (const layer of layers) {
      const host = document.createElement("div");
      host.innerHTML = renderToStaticMarkup(layer);
      const svg = host.querySelector("svg")!;
      expect(svg.style.width).toBe(small ? "" : "2000000px");
      expect(svg.style.overflow).toBe(small ? "" : "hidden");
      expect(svg.hasAttribute("viewBox")).toBe(!small);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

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

    const methods = ["rectangle", "polygon", "ellipse", "path"] as const;
    const spies = methods.map((method) => vi.spyOn(RoughGenerator.prototype, method));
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
    expect(path1.getAttribute("d")).toBe(path0.getAttribute("d"));
    expect(path0.getAttribute("transform")).toBe("translate(100 120)");
    expect(path1.getAttribute("transform")).toBe("translate(140 95)");
    expect(el0.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(stroke));
    expect(el1.firstElementChild?.getAttribute("transform")).toBe(inkRotateTransform(moved));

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

    const bounds0 = inkShapeBounds(stroke);
    const bounds1 = inkShapeBounds(moved);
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

    const original = el0.firstElementChild!;
    const translated = el1.firstElementChild!;
    expect(original.getAttribute("transform")).toBe(inkRotateTransform(box));
    expect(translated.getAttribute("transform")).toBe(inkRotateTransform(moved));
    expect(original.firstElementChild?.getAttribute("transform")).toBe("translate(100 200)");
    expect(translated.firstElementChild?.getAttribute("transform")).toBe("translate(125 215)");
    expect(el0.querySelector("text")?.getAttribute("x")).toBe("170");
    expect(el1.querySelector("text")?.getAttribute("x")).toBe("195");
    expect(translated.firstElementChild?.querySelector("text")).toBeNull();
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

    const both = nudgeSelection(board.cards, board.ink, new Set(), new Set(["b1", "b2", "arr"]), 50, 20);
    const resolvedBoth = resolveBindings({ ...board, ink: both.shapes });
    const movedArrow = resolvedBoth.ink.find((s) => s.id === "arr")!;
    const movedSvg = renderToStaticMarkup(createElement(InkShapeView, { shape: movedArrow }));
    expect(movedSvg.match(/d="[^"]+"/g)).toEqual(initialPaths);
    expect(movedSvg).toContain('transform="translate(150 50)"');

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

function layersOf(shape: InkShape): string {
  const kinds: string[] = [];
  for (const p of renderShape(shape).querySelectorAll("g > g > path")) {
    const [kind] = Object.entries(ROUGH_STYLE).find(([, s]) => s.fill === p.getAttribute("fill") && s.stroke === p.getAttribute("stroke") && s.opacity === p.getAttribute("opacity")) ?? ["?"];
    const label = p.hasAttribute("stroke-dasharray") ? `${kind}~` : kind;
    if (kinds.at(-1) !== label) kinds.push(label);
  }
  return kinds.join(" ");
}

describe("rough path layers", () => {
  it("paints fills under outlines, connector heads as fills, and falls back to a solid wash when oversized", () => {
    let n = 0;
    const at = (kind: string, rest: Record<string, unknown> = {}) => ({ id: `shape-${n++}`, seed: 7, kind, x1: 0, y1: 0, x2: 120, y2: 80, ...rest }) as InkShape;
    const table = [
      at("rect"),
      at("rect", { strokeStyle: "smooth" }),
      at("rect", { fillStyle: "hachure" }),
      at("rect", { fillStyle: "fill", strokeStyle: "dashed" }),
      at("rect", { fillStyle: "pattern" }),
      at("rect", { fillStyle: "lined-fill", strokeStyle: "none" }),
      at("rect", { fillStyle: "semi", strokeStyle: "sketchy" }),
      at("rect", { fillStyle: "hachure", x2: 9000 }),
      at("rect", { fillStyle: "cross-hatch", strokeStyle: "sketchy", x2: 9000 }),
      at("cloud", { fillStyle: "solid", strokeStyle: "sketchy" }),
      at("x-box", { fillStyle: "fill" }),
      at("x-box", { fillStyle: "none" }),
      at("line"),
      at("line", { strokeStyle: "none" }),
      at("arrow", { strokeStyle: "dotted" }),
      at("arrow", { arrowheadStart: "dot", strokeStyle: "sketchy" }),
      at("arrow", { arrowheadStart: "arrow", arrowheadEnd: "none", strokeStyle: "smooth" }),
      at("line", { arrowheadEnd: "bar", strokeStyle: "sketchy", x2: 9000 }),
    ].map(layersOf);
    expect(table).toEqual([
      "stroke",
      "stroke",
      "sketch stroke",
      "fill stroke~",
      "sketch stroke",
      "solid sketch",
      "semi stroke",
      "solid stroke",
      "solid stroke",
      "solid stroke",
      "fill stroke detail",
      "stroke",
      "stroke",
      "",
      "stroke~ stroke",
      "stroke fill stroke",
      "stroke",
      "stroke fill",
    ]);
  });

  it("clears the draft for text and hides pooled paths a smaller draft no longer uses", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const ref = createRef<ActiveInkOverlayHandle>();
    const shown = () => [...host.querySelectorAll<SVGPathElement>(".layer--ink-draft > g:last-child > path")].filter((p) => p.style.display !== "none").length;
    const stroke = host.querySelector.bind(host, ".layer--ink-draft > path");
    try {
      flushSync(() => root.render(createElement(ActiveInkOverlay, { ref })));
      ref.current!.setDraft({ id: "a", seed: 3, kind: "rect", x1: 10, y1: 10, x2: 90, y2: 60, fillStyle: "hachure", strokeStyle: "sketchy" });
      const many = shown();
      expect(many).toBeGreaterThan(1);
      ref.current!.setDraft({ id: "b", seed: 3, kind: "rect", x1: 10, y1: 10, x2: 90, y2: 60, strokeStyle: "smooth" });
      expect(shown()).toBe(1);
      ref.current!.setDraft({ id: "c", seed: 4, kind: "stroke", size: 4, color: "#f00", points: [[5, 5, 0.5], [30, 40, 0.5]] });
      expect(shown()).toBe(0);
      expect(stroke()?.getAttribute("d")).toBeTruthy();
      expect(stroke()?.getAttribute("style")).toContain("#f00");
      ref.current!.setDraft({ id: "d", seed: 1, kind: "text", x: 0, y: 0, text: "Hi", size: 20 });
      expect(stroke()?.hasAttribute("d")).toBe(false);
      expect(stroke()?.hasAttribute("transform")).toBe(false);
      expect(shown()).toBe(0);
    } finally {
      root.unmount();
    }
  });
});
