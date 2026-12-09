// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import { targetLookup } from "../engine/notes";
import type { Card } from "../types";
import { Minimap, type MinimapHandle } from "./Minimap";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

describe("Minimap", () => {
  it("moves the viewport indicator via CSS transform without mutating SVG geometry attributes", () => {
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    roots.push({ root, el });
    const ref = createRef<MinimapHandle>();
    const card: Card = {
      id: "c1",
      kind: "html",
      title: "One",
      order: 0,
      url: "/s/c1",
      frame: { x: 0, y: 0, w: 600, h: 400 },
      rev: 1,
    };
    flushSync(() => {
      root.render(
        createElement(Minimap, {
          ref,
          cards: [card],
          frames: [],
          ink: [],
          marks: [],
          targets: targetLookup({ cards: [card], frames: [], ink: [], edges: [] }),
          selection: new Set<string>(),
          camera: { x: 0, y: 0, z: 1 },
          viewport: { w: 1200, h: 800 },
          onCamera: () => undefined,
          onGlide: () => undefined,
        }),
      );
    });

    const view = el.querySelector<SVGSVGElement>("[data-minimap-view]");
    const rect = view?.querySelector("rect");
    expect(view).not.toBeNull();
    expect(rect).not.toBeNull();
    const initialTransform = view?.style.transform ?? "";
    expect(initialTransform).toMatch(/^translate3d\([^)]+\) scale\([^)]+\)$/);

    // Pan and zoom via imperative syncCamera: only style.transform updates, never rect x/y/width/height.
    const initialRectAttrs = ["x", "y", "width", "height"].map((a) => rect?.getAttribute(a));
    ref.current?.syncCamera({ x: -240, y: -120, z: 1 });
    const pannedTransform = view?.style.transform ?? "";
    expect(pannedTransform).not.toBe(initialTransform);
    expect(pannedTransform).toMatch(/^translate3d\([^)]+\) scale\([^)]+\)$/);

    ref.current?.syncCamera({ x: -240, y: -120, z: 0.5 });
    const zoomedTransform = view?.style.transform ?? "";
    expect(zoomedTransform).not.toBe(pannedTransform);
    expect(["x", "y", "width", "height"].map((a) => rect?.getAttribute(a))).toEqual(initialRectAttrs);
  });
});
