// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ActiveInkOverlay, type ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import { InkShapeView } from "../primitives/InkShapeView";
import { primitiveToInk } from "./agentCanvas";
import { applyArrowPrefs, parseArrowPrefs } from "./arrowPrefs";
import { edgePaths } from "./edgePaths";
import { mergeServerBoard } from "./server-sync/boardMerge";
import { normalizeBoard } from "./server-sync/boardDecode";
import { dashLength } from "./dashes";

const arrow = { id: "a", seed: 4, kind: "arrow", strokeStyle: "dashed", x1: 10, y1: 0, x2: 180, y2: 90 } as const;

it("fits alternating dashes and gaps to the path, with ink at both ends of open paths", () => {
  expect(dashLength(104, 2, false)).toBe(8);
  expect(dashLength(104, 2, true)).toBeCloseTo(104 / 14);
  expect(dashLength(5, 2, false)).toBe(5);
  expect(dashLength(0, 2, true)).toBe(8);
  expect(dashLength(300, 4, false)).toBeGreaterThan(dashLength(300, 2, false));
});

it.each(["straight", "curved", "elbow"] as const)(
  "dashes only the %s shaft for ink and card connections",
  (routing) => {
    const svg = renderToStaticMarkup(createElement(InkShapeView, { shape: { ...arrow, routing } }));
    const paths = svg.match(/<path [^>]*>/g)!;
    expect(paths).toHaveLength(2);
    expect(paths[0]).toContain("stroke-dasharray");
    expect(paths[0]).not.toContain("stroke-dashoffset");
    expect(paths[1]).not.toContain("stroke-dasharray");
    const from = { x: 0, y: 0, w: 100, h: 100, zIndex: 1 };
    const to = { ...from, x: 280, y: 70 };
    const edge = { id: "ab", routing };
    const dashed = edgePaths(from, to, { ...edge, style: "dashed" }, 7);
    expect(dashed.dash).toBeGreaterThan(0);
    expect(dashed.head).toBe(edgePaths(from, to, edge, 7).head);
    expect(edgePaths(from, to, edge, 7).dash).toBeUndefined();
    const flow = edgePaths(from, to, { ...edge, style: "flow" }, 7);
    expect(flow).toMatchObject({ shaft: dashed.shaft, head: dashed.head, dash: 6, dashOffset: -12 });
  },
);

it("moves one dash and gap toward the arrowhead, even when it is at the start", () => {
  const shape = { ...arrow, strokeStyle: "flow" as const, strokeWidth: 5, waypoints: [{ x: 50, y: 40 }] };
  for (const reverse of [false, true]) {
    const svg = renderToStaticMarkup(createElement(InkShapeView, {
      shape: { ...shape, arrowheadStart: reverse ? "arrow" : "none", arrowheadEnd: reverse ? "none" : "arrow" },
    }));
    const paths = svg.match(/<path [^>]*>/g)!;
    expect(paths[0]).toContain('stroke-dasharray="8"');
    expect(paths[0]).toContain(`stroke-dashoffset="${reverse ? 16 : -16}"`);
    expect(paths[1]).not.toContain("stroke-dash");
  }
});

it.each(["rect", "diamond", "ellipse", "cloud", "hexagon", "note", "check-box"] as const)(
  "keeps the %s fill and interior details solid",
  (kind) => {
    const shape = { ...arrow, kind, fillStyle: "solid" as const, label: "Test" };
    const svg = renderToStaticMarkup(createElement(InkShapeView, { shape }));
    const paths = svg.match(/<path [^>]*>/g)!;
    expect(paths[0]).toContain('fill="currentColor"');
    expect(paths.filter((p) => p.includes("stroke-dasharray"))).toEqual([paths[1]]);
    expect(svg).toContain(">Test</tspan>");
  },
);

it("keeps a dash-only change when merging a board and remembers dashed arrows", () => {
  const primitive = { kind: "rect", id: "r", x: 0, y: 0, w: 100, h: 70 };
  const local = normalizeBoard({ ink: [{ ...arrow, strokeStyle: "smooth" }], primitives: [primitive] }).board;
  const server = normalizeBoard({ ink: [arrow], primitives: [{ ...primitive, strokeStyle: "dashed" }] }).board;
  const next = mergeServerBoard(local, server, new Set(), "server");
  expect(next.ink[0]).toMatchObject(arrow);
  expect(primitiveToInk(next.primitives![0]!)).toMatchObject({ strokeStyle: "dashed" });
  const updated = normalizeBoard({ ink: [{ ...arrow, label: "Retry" }] }).board;
  expect(mergeServerBoard(next, updated, new Set(), "server").ink[0]).toMatchObject({ label: "Retry" });
  const prefs = parseArrowPrefs('{"style":"dashed"}');
  expect(applyArrowPrefs({ ...arrow, strokeStyle: "smooth" }, prefs)).toEqual(arrow);
});

it("clears dashes when a pooled path is reused for a continuous stroke", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const ref = createRef<ActiveInkOverlayHandle>();
  try {
    flushSync(() => root.render(createElement(ActiveInkOverlay, { ref })));
    ref.current!.setDraft(arrow);
    ref.current!.setPreviewShapes([arrow]);
    expect(host.querySelectorAll("[stroke-dasharray]")).toHaveLength(2);
    const flow = applyArrowPrefs(arrow, parseArrowPrefs('{"style":"flow"}'));
    ref.current!.setDraft(flow);
    ref.current!.setPreviewShapes([flow]);
    expect(host.querySelectorAll("[stroke-dashoffset]")).toHaveLength(2);
    ref.current!.setDraft({ ...arrow, strokeStyle: "smooth" });
    ref.current!.setPreviewShapes([{ ...arrow, kind: "rect", strokeStyle: "smooth" }]);
    expect(host.querySelectorAll("[stroke-dasharray]")).toHaveLength(0);
    expect(host.querySelectorAll("[stroke-dashoffset]")).toHaveLength(0);
  } finally {
    root.unmount();
  }
});
