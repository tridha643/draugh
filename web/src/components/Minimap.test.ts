// @vitest-environment happy-dom
import { createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import { unionBoundsOrNull, type Camera } from "../engine/camera";
import { minimapPointToCamera, minimapTransform, minimapWorld, viewportWorldRect, worldToMinimap } from "../engine/minimap";
import { targetLookup } from "../engine/notes";
import type { Card } from "../types";
import type { Point } from "../../../src/domain/geo";
import { Minimap, type MinimapHandle } from "./Minimap";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

const VIEWPORT = { w: 1200, h: 800 };
const cardAt = (id: string, x: number, y: number): Card => ({ id, kind: "html", title: id, order: 0, url: `/s/${id}`, frame: { x, y, w: 600, h: 400 }, rev: 1 });
/** A board far larger than the viewport, so the view rect is a small part of the map. */
const FAR_CARDS = [cardAt("a", 0, 0), cardAt("b", 6000, 4000)];
const T = minimapTransform(minimapWorld(unionBoundsOrNull(FAR_CARDS.map((c) => c.frame)), viewportWorldRect({ x: 0, y: 0, z: 1 }, VIEWPORT)));

/** Where the middle of what `cam` shows sits on the map. */
function viewCenter(cam: Camera): Point {
  const r = viewportWorldRect(cam, VIEWPORT);
  return worldToMinimap(T, { x: r.x + r.w / 2, y: r.y + r.h / 2 });
}

interface Mounted {
  readonly map: HTMLElement;
  readonly handle: MinimapHandle;
  /** Every camera the minimap set directly, in order. */
  readonly moves: Array<{ readonly cam: Camera; readonly commit: boolean }>;
  /** Every camera the minimap asked the board to fly to. */
  readonly flights: Camera[];
}

function mountFar(camera: Camera): Mounted {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  Element.prototype.setPointerCapture ??= () => undefined;
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  const ref = createRef<MinimapHandle>();
  const moves: Mounted["moves"] = [];
  const flights: Camera[] = [];
  flushSync(() => {
    root.render(
      createElement(Minimap, {
        ref,
        cards: FAR_CARDS,
        frames: [],
        ink: [],
        marks: [],
        targets: targetLookup({ cards: FAR_CARDS, frames: [], ink: [], edges: [] }),
        selection: new Set<string>(),
        camera,
        viewport: VIEWPORT,
        onCamera: (cam: Camera, commit: boolean) => moves.push({ cam, commit }),
        onGlide: (cam: Camera) => flights.push(cam),
      }),
    );
  });
  const map = el.querySelector<HTMLElement>(".minimap__map");
  if (!map || !ref.current) throw new Error("minimap did not mount open");
  return { map, handle: ref.current, moves, flights };
}

function pointer(map: HTMLElement, type: "pointerdown" | "pointermove" | "pointerup", at: Point): void {
  flushSync(() => {
    map.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: at.x, clientY: at.y }));
  });
}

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

  it("grabs the view where the canvas really is, not where React last committed it", () => {
    const m = mountFar({ x: 0, y: 0, z: 1 });
    // A wheel pan has moved the canvas; React state has not caught up yet.
    const live: Camera = { x: -3000, y: -2000, z: 1 };
    m.handle.syncCamera(live);
    const at = viewCenter(live);
    pointer(m.map, "pointerdown", at);
    pointer(m.map, "pointerup", at);
    expect(m.flights).toEqual([]);
    const landed = m.moves.at(-1);
    expect(landed?.commit).toBe(true);
    expect(landed?.cam.x).toBeCloseTo(live.x, 6);
    expect(landed?.cam.y).toBeCloseTo(live.y, 6);
  });

  it("lets a click with a pixel of jitter finish its flight to the pressed point", () => {
    const start: Camera = { x: 0, y: 0, z: 1 };
    const m = mountFar(start);
    const pressed = viewCenter({ x: -5000, y: -3400, z: 1 });
    pointer(m.map, "pointerdown", pressed);
    pointer(m.map, "pointermove", { x: pressed.x + 1.5, y: pressed.y - 1 });
    pointer(m.map, "pointerup", { x: pressed.x + 1.5, y: pressed.y - 1 });
    const target = minimapPointToCamera(T, pressed, start, VIEWPORT);
    expect(m.flights).toHaveLength(1);
    expect(m.flights[0]?.x).toBeCloseTo(target.x, 6);
    expect(m.flights[0]?.y).toBeCloseTo(target.y, 6);
    // Nothing set the camera directly: the jitter never turned the click into a drag.
    expect(m.moves).toEqual([]);
  });

  it("takes over a flight without a jump once the pointer drags away", () => {
    const m = mountFar({ x: 0, y: 0, z: 1 });
    const pressed = viewCenter({ x: -5000, y: -3400, z: 1 });
    pointer(m.map, "pointerdown", pressed);
    // The flight is partway there when the drag begins.
    const midway: Camera = { x: -2500, y: -1700, z: 1 };
    m.handle.syncCamera(midway);
    pointer(m.map, "pointermove", { x: pressed.x + 10, y: pressed.y });
    expect(m.moves.at(-1)?.cam.x).toBeCloseTo(midway.x, 6);
    expect(m.moves.at(-1)?.cam.y).toBeCloseTo(midway.y, 6);
    pointer(m.map, "pointermove", { x: pressed.x + 30, y: pressed.y });
    expect(viewCenter(m.moves.at(-1)?.cam ?? midway).x - viewCenter(midway).x).toBeCloseTo(20, 6);
  });

  it("scrubs the view one-to-one once the pointer travels past the slop", () => {
    const live: Camera = { x: -3000, y: -2000, z: 1 };
    const m = mountFar(live);
    const at = viewCenter(live);
    pointer(m.map, "pointerdown", at);
    pointer(m.map, "pointermove", { x: at.x + 20, y: at.y + 10 });
    const dragged = m.moves.at(-1);
    expect(dragged?.commit).toBe(false);
    const center = viewCenter(dragged?.cam ?? live);
    expect(center.x - at.x).toBeCloseTo(20, 6);
    expect(center.y - at.y).toBeCloseTo(10, 6);
    pointer(m.map, "pointerup", { x: at.x + 20, y: at.y + 10 });
    expect(m.moves.at(-1)?.commit).toBe(true);
  });
});
