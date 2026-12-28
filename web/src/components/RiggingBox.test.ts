// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveZoom } from "../engine/liveZoom";
import type { RigShape } from "../engine/rigShapes";
import type { Card } from "../types";
import { RiggingBox } from "./RiggingBox";
import { SelectionOverlay } from "./WorldOverlays";

const mounted: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

function mount(node: ReturnType<typeof createElement>): HTMLElement {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  flushSync(() => root.render(node));
  mounted.push({ root, el });
  return el;
}

const box: RigShape = { id: "r", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 400, y2: 200 };
const markSize = (el: HTMLElement): number => Number(el.querySelector('[data-rig-handle="nw"] .rig-handle__mark')?.getAttribute("width"));

describe("live-zoom selection chrome", () => {
  it("handles and hairlines stay the same screen size mid-zoom, without waiting for the camera to settle", () => {
    const zoom = createLiveZoom(1);
    const el = mount(createElement(RiggingBox, { cards: [], shapes: [box], zoom }));
    expect(markSize(el)).toBe(8);
    for (const z of [0.25, 0.5, 2, 3]) {
      flushSync(() => zoom.set(z));
      expect(markSize(el) * z).toBeCloseTo(8, 6);
      expect(Number(el.querySelector("svg.rig-layer")?.getAttribute("stroke-width")) * z).toBeCloseTo(1, 6);
    }
  });

  it("snap guides and the marquee keep a 1px hairline through a zoom", () => {
    const zoom = createLiveZoom(1);
    const el = mount(createElement(SelectionOverlay, { zoom }));
    flushSync(() => zoom.set(0.25));
    expect(el.querySelector("svg.layer--selection")?.getAttribute("stroke-width")).toBe("4");
  });

  it("only notifies on a real change", () => {
    const zoom = createLiveZoom(1);
    let calls = 0;
    const off = zoom.subscribe(() => calls++);
    zoom.set(1);
    zoom.set(2);
    zoom.set(2);
    zoom.set(0);
    zoom.set(Number.NaN);
    off();
    zoom.set(3);
    expect(calls).toBe(1);
    expect(zoom.get()).toBe(3);
  });
});

it("leaves out the top handle over one Card on a touch screen, where it would cover the Card's buttons", () => {
  const handles = (count: number) => {
    const cards = Array.from({ length: count }, (_, i): Card => ({ id: `c${i}`, kind: "html", title: "", rev: 1, order: i, frame: { x: 0, y: 0, w: 400, h: 200 } }));
    const el = mount(createElement(RiggingBox, { cards, shapes: [], zoom: createLiveZoom(1) }));
    return [...el.querySelectorAll("[data-rig-handle]")].map((handle) => handle.getAttribute("data-rig-handle"));
  };
  expect(handles(1)).toContain("n");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  expect(handles(1)).not.toContain("n");
  expect(handles(1)).toContain("nw");
  expect(handles(2)).toContain("n");
  vi.unstubAllGlobals();
});
