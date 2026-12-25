// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GEO_KINDS } from "../../../src/domain/geo";
import { ActiveInkOverlay, type ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import { InkShapeView } from "../primitives/InkShapeView";
import { primitiveToInk } from "./agentCanvas";
import { toInkShape, toPrimitive } from "./server-sync/inkDecode";
import { regionMark } from "./generate";
import { insideClosedShape } from "./bucketFill";
import { hitTestInkSegment, hitTestShape } from "./inkHitTest";
import { portPoint, snapTargets } from "./snapTargets";

const base = { id: "node", seed: 7, x1: 110, y1: 120, x2: 10, y2: 20 };
const triangle = { ...base, kind: "triangle", label: "Alert" } as const;

it.each(GEO_KINDS)("renders %s as real paths on both ink layers", (kind) => {
  const ink = toInkShape({ ...base, kind, label: "Step" })!;
  const primitive = toPrimitive({ id: "p", kind, x: 10, y: 20, w: 100, h: 100, text: "Step" })!;
  const overlay = primitiveToInk(primitive)!;
  for (const shape of [ink, overlay]) {
    expect(shape).toMatchObject({ kind, label: "Step" });
    const svg = renderToStaticMarkup(createElement(InkShapeView, { shape }));
    expect(svg).toContain('d="M');
    expect(svg).toContain("Z");
    expect(svg).not.toMatch(/NaN|undefined|Infinity/);
    expect(svg).toContain('data-font="tldraw"');
    expect(svg).toContain('text-anchor="middle"');
    expect(svg).toContain(">Step</tspan>");
  }
  const filled = renderToStaticMarkup(
    createElement(InkShapeView, { shape: { ...base, kind, fillStyle: "hachure", strokeStyle: "sketchy" } }),
  );
  expect(filled).toContain('opacity="0.38"');
  expect(filled).not.toMatch(/NaN|undefined|Infinity/);
});

it("selects and erases the visible cloud curve instead of its control polygon", () => {
  const cloud = { ...base, kind: "cloud", x1: 0, y1: 0, x2: 1000, y2: 800 } as const;
  expect(hitTestShape(cloud, { x: 130, y: 311 }, 2)).toBe(true);
  expect(hitTestInkSegment(cloud, { x: 129, y: 311 }, { x: 131, y: 311 }, 2)).toBe(true);
  expect(hitTestShape(cloud, { x: 140, y: 320 }, 2)).toBe(false);
});

it("uses the outline for selection, bucket fill, snapping and review crops", () => {
  expect(insideClosedShape(triangle, { x: 11, y: 21 })).toBe(false);
  expect(insideClosedShape(triangle, { x: 60, y: 65 })).toBe(true);
  expect(hitTestShape(triangle, { x: 60, y: 65 }, 1)).toBe(true);
  expect(hitTestShape(triangle, { x: 11, y: 21 }, 1)).toBe(false);
  const [target] = snapTargets({ cards: [], frames: [], ink: [triangle] });
  expect(portPoint(target!, "e")).toEqual({ x: 85, y: 70 });
  const mark = regionMark("Check", { x: 10, y: 20, w: 100, h: 100 }, null, [triangle]);
  expect(mark.shapes.map((s) => s.shape)).toEqual(["line", "line", "line"]);
  expect(mark.text).toContain("Alert");
});

it("repositions the label during a drag and resets the pooled text anchor afterwards", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const ref = createRef<ActiveInkOverlayHandle>();
  try {
    flushSync(() => root.render(createElement(ActiveInkOverlay, { ref })));
    ref.current!.setPreviewShapes([triangle]);
    const label = host.querySelector("text")!;
    expect(label.getAttribute("x")).toBe("60");
    expect(label.getAttribute("text-anchor")).toBe("middle");
    ref.current!.setPreviewShapes([{ ...triangle, x1: 210 }]);
    expect(label.getAttribute("x")).toBe("110");
    ref.current!.setPreviewShapes([{ id: "t", kind: "text", size: 16, x: 5, y: 9, text: "Plain", seed: 1 }]);
    expect(label.getAttribute("text-anchor")).toBe("start");
    expect(label.textContent).toBe("Plain");
  } finally {
    root.unmount();
  }
});

it("wraps a sticky note and keeps its default wash", () => {
  const svg = renderToStaticMarkup(
    createElement(InkShapeView, {
      shape: { ...base, kind: "note", label: "Retry failed jobs", x1: 190, y1: 180 },
    }),
  );
  expect(svg).toContain('data-fill-style="solid"');
  expect(svg).toContain(">Retry failed</tspan>");
  expect(svg).toContain(">jobs</tspan>");
});
