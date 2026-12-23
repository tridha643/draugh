// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RoughGenerator } from "roughjs/bin/generator.js";
import { ARROWHEADS } from "../../../src/domain/geo";
import { TOOL_KEYS } from "./dockTools";
import { tryDoubleTapRigHandle } from "../hooks/rigDoubleTap";
import { materializeDraw } from "../hooks/gestureDraw";
import { ActiveInkOverlay, type ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import { InkShapeView } from "../primitives/InkShapeView";
import type { InkShape } from "../types";
import { shapeLivesInsideCard } from "./sectionAnchor";
import { minimapInk } from "./minimap";
import { edgePaths } from "./edgePaths";
import { normalizeBoard } from "./server-sync/boardDecode";
import { editWaypoint, moveEndpoint, worldWaypoints, lineEndpoints, lineMidpoint } from "./lineHandles";
import { resizeSelection } from "./resizeSelection";
import { translateShape } from "./translateSelection";
import { arrowTangentFrom, linePolyline, setLineRouting, smoothLinePaths } from "./lineRouting";
import { hitTestInkShape } from "./inkHitTest";
import { inkShapeBounds } from "./inkShapeBounds";

const base = { id: "edge", kind: "line", seed: 4, x1: 0, y1: 0, x2: 100, y2: 0, strokeStyle: "smooth" } as const;
const middle = { x: 50, y: 80 };
const line = { ...base, waypoints: [middle] };
const paths = (shape: InkShape) =>
  renderToStaticMarkup(createElement(InkShapeView, { shape })).match(/<path [^>]*>/g) ?? [];

it.each(ARROWHEADS)("draws %s independently on each end of a dotted shaft", (head) => {
  const shape = { ...line, arrowheadEnd: head, arrowheadStart: head, strokeStyle: "dotted" as const };
  const rendered = paths(shape);
  expect(rendered).toHaveLength(head === "none" ? 1 : 3);
  expect(rendered[0]).toContain('stroke-dasharray="0 ');
  expect(rendered.slice(1).join("")).not.toContain("stroke-dasharray");
  const { head: end, tail: start } = smoothLinePaths(shape);
  if (head !== "none") expect(end).not.toEqual(start);
  expect(rendered.join("")).not.toMatch(/NaN|Infinity/);
});

it("uses the first and last non-collapsed tangents for markers", () => {
  const shape = { ...line, waypoints: [{ x: 0, y: 0 }, middle, { x: 70, y: 30 }, { x: 100, y: 0 }] };
  expect(arrowTangentFrom(shape, true)).toEqual(middle);
  expect(arrowTangentFrom(shape)).toEqual({ x: 70, y: 30 });
  expect(paths({ ...shape, kind: "arrow", arrowheadEnd: "none" })).toHaveLength(1);
  expect(paths({ ...shape, kind: "arrow", strokeStyle: "none" })).toHaveLength(0);
});

it("uses the actual spline for labels, picking and erasing and stays within the knot bounds", () => {
  const curve = setLineRouting(line, "curved");
  expect(smoothLinePaths(line).shaft).toBe("M 0 0 L 50 80 L 100 0");
  expect(smoothLinePaths(curve).shaft.split(" C ")).toHaveLength(3);
  expect(inkShapeBounds(curve)).toEqual({ x: 0, y: 0, w: 100, h: 80 });
  expect(lineMidpoint(curve).x).toBeCloseTo(middle.x);
  expect(lineMidpoint(curve).y).toBeCloseTo(middle.y);
  expect(linePolyline(curve).every((p) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 80)).toBe(true);
  expect(hitTestInkShape(curve, { x: 25, y: 50 }, 1)).toBe(true);
  expect(hitTestInkShape(line, { x: 25, y: 50 }, 1)).toBe(false);
  expect(hitTestInkShape(line, { x: 50, y: 0 }, 2)).toBe(false);
  const elbow = linePolyline(setLineRouting(line, "elbow"));
  expect(elbow).toContainEqual(middle);
  expect(elbow.every((p, i) => !i || p.x === elbow[i - 1]?.x || p.y === elbow[i - 1]?.y)).toBe(true);
});

it("keeps a segment outside a card visible and follows its points on the minimap", () => {
  const card = { x: 0, y: 0, w: 100, h: 60, zIndex: 1 };
  expect(shapeLivesInsideCard(base, card)).toBe(true);
  expect(shapeLivesInsideCard(line, card)).toBe(false);
  const transform = { scale: 1, originX: 0, originY: 0, offsetX: 0, offsetY: 0 };
  expect(minimapInk(transform, line, inkShapeBounds(line))).toEqual({
    kind: "path",
    points: "0.0,0.0 50.0,80.0 100.0,0.0",
  });
  const other = { ...card, x: 200 };
  expect(edgePaths(card, other, { id: "e", style: "dotted" }, 7).dash).toMatch(/^0 /);
  expect(edgePaths(card, other, { id: "e", style: "none" }, 7)).toMatchObject({ shaft: "", head: "" });
});

it("transforms every knot and bakes rotation before moving a point", () => {
  expect(translateShape(line, 20, 30).waypoints).toEqual([{ x: 70, y: 110 }]);
  const resized = resizeSelection({
    cards: [],
    shapes: [line],
    selectedCardIds: new Set(),
    selectedInkIds: new Set([line.id]),
    handle: "se",
    startPointer: { x: 100, y: 80 },
    pointer: { x: 200, y: 160 },
  });
  expect(resized.shapes[0]?.waypoints).toEqual([{ x: 100, y: 160 }]);
  const rotated = { ...line, rotation: Math.PI / 2 };
  expect(worldWaypoints(rotated)[0]?.x).toBeCloseTo(10);
  const point = { x: 20, y: 20 };
  const moved = moveEndpoint(rotated, "waypoint-0", point);
  expect(moved.rotation).toBe(0);
  expect(moved.waypoints).toEqual([point]);
  expect(lineEndpoints(moved)).toEqual(lineEndpoints(rotated));
  const removed = editWaypoint(rotated, "waypoint-0", null);
  expect(lineEndpoints(removed)).toEqual(lineEndpoints(rotated));
  expect(removed.waypoints).toBeUndefined();
});

it("adds interior points in order and removes individual handles on double tap", () => {
  const first = editWaypoint(base, "mid", middle, true);
  const second = editWaypoint(first, "waypoint-0", { x: 75, y: 20 }, true);
  expect(second).toMatchObject({ waypoints: [middle, { x: 75, y: 20 }] });
  let board = normalizeBoard({ ink: [second] }).board;
  const remove = () =>
    tryDoubleTapRigHandle(
      "main",
      "waypoint-0",
      board,
      new Set(),
      new Set([base.id]),
      () => true,
      (next) => {
        board = next;
      },
    );
  expect(remove()).toBe(true);
  expect(board.ink[0]).toMatchObject({ waypoints: [{ x: 75, y: 20 }] });
  expect(remove()).toBe(true);
  expect(board.ink[0]).toMatchObject({ routing: "straight" });
  expect(paths(board.ink[0]!)[0]).toContain("M 0 0 L 100 0");
});

it("keeps legacy wash, semi and opaque fills distinct even without an outline", () => {
  const rect = { ...base, kind: "rect", y2: 80, strokeStyle: "none" } as const;
  expect(paths({ ...rect, fillStyle: "solid" })[0]).toContain('opacity="0.2"');
  expect(paths({ ...rect, fillStyle: "semi" })[0]).toContain('opacity="0.45"');
  expect(paths({ ...rect, fillStyle: "fill" })[0]).toContain('opacity="1"');
  expect(paths({ ...rect, fillStyle: "none" })).toEqual([]);
  expect(paths({ ...rect, kind: "check-box", fillStyle: "fill" }).at(-1)).toContain('stroke="var(--ground, white)"');
  for (const fillStyle of ["pattern", "lined-fill"] as const) {
    const painted = paths({ ...rect, fillStyle, strokeStyle: "dotted" });
    expect(painted.at(-1)).toContain("stroke-dasharray");
    expect(painted.slice(0, -1).join("")).not.toContain("stroke-dasharray");
    expect(painted.length).toBeGreaterThan(fillStyle === "pattern" ? 1 : 2);
  }
});

it("bounds hatch work before rough scans rows or samples a giant ellipse", () => {
  const methods = ["rectangle", "polygon", "ellipse", "path"] as const;
  const box = { ...base, kind: "rect", fillStyle: "pattern", x2: 80, y2: 60 } as const;
  expect(paths(box)[0]).toContain('opacity="0.38"');
  const calls = methods.map((method) =>
    vi.spyOn(RoughGenerator.prototype, method).mockImplementation(() => { throw Error("Unbounded rough call"); }),
  );
  try {
    for (const kind of ["rect", "diamond", "ellipse", "triangle"] as const) {
      for (const fillStyle of ["hachure", "cross-hatch", "pattern", "lined-fill"] as const) {
        const shape = { ...base, kind, fillStyle, strokeStyle: "sketchy" } as const;
        for (const [x2, y2] of [[3000, 3000], [-1e9, 20], [20, 1e9]] as const) {
          const painted = paths({ ...shape, x2, y2 });
          expect(painted).toHaveLength(2);
          expect(painted[0]).toContain('opacity="0.2"');
          expect(painted.join("").length).toBeLessThan(1000);
        }
      }
    }
    expect(paths({ ...box, y1: 1e17, y2: 1e17 + 64, strokeStyle: "none" })).toHaveLength(1);
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  } finally {
    for (const call of calls) call.mockRestore();
  }
});

it("draws a yellow translucent highlighter and clears the draft and preview for normal pen strokes", () => {
  expect(TOOL_KEYS.get("m")).toBe("highlighter");
  const marker = materializeDraw(
    {
      ...base,
      kind: "draw",
      drawKind: "stroke",
      size: 18,
      highlighter: true,
      points: [
        [0, 0, 0.2],
        [100, 0, 0.8],
      ],
      fill: false,
      recognize: false,
      fromCard: null,
      targetIndex: null,
      startHit: null,
      endHit: null,
    },
    {},
  );
  expect(marker).toMatchObject({ kind: "stroke", highlighter: true, color: "#f1ac4b" });
  expect(paths(marker)[0]).toContain('opacity="0.38"');
  const rootHost = document.createElement("div");
  const root = createRoot(rootHost);
  const ref = createRef<ActiveInkOverlayHandle>();
  try {
    flushSync(() => root.render(createElement(ActiveInkOverlay, { ref })));
    ref.current!.setDraft(marker);
    ref.current!.setPreviewShapes([marker]);
    expect(rootHost.querySelectorAll('path[opacity="0.38"]')).toHaveLength(2);
    const pen = { ...marker, highlighter: undefined, color: undefined };
    ref.current!.setDraft(pen);
    ref.current!.setPreviewShapes([pen]);
    expect(rootHost.querySelectorAll("path[opacity]")).toHaveLength(0);
    ref.current!.setPreviewShapes([{ ...base, strokeStyle: "dotted" }]);
    expect(rootHost.querySelector("[stroke-dasharray]")?.getAttribute("stroke-linecap")).toBe("round");
  } finally {
    root.unmount();
  }
});
