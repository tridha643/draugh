import { describe, expect, it } from "vitest";
import type { Card, Edge } from "../types";
import { fitBounds, panBy, type Camera } from "./camera";
import { cardInView, neighborCard, trackCardSwipe } from "./cardSwipe";
import { boundsCenter } from "./planeGeometry";

const card = (id: string, column: number, row: number) => ({ id, title: id, kind: "html", rev: 1, frame: { x: column * 540, y: row * 420, w: 460, h: 340 } }) as unknown as Card;
const a = card("a", 0, 0);
const b = card("b", 1, 0);
const c = card("c", 1, 1);
const cards = [a, b, c];
const view = { w: 390, h: 660 };
const fit = ({ frame }: Card): Camera => fitBounds(frame, view, 16);
const start = { x: 200, y: 300 };
const swipe = (from: Card | null, home: Camera, at = start, live = home) => trackCardSwipe({ cards, edges: [], from, home, live, view, start: at, fit });

describe("neighborCard", () => {
  const next = (from: Card, direction: "left" | "right" | "up" | "down", edges: Edge[] = [], among = cards) => neighborCard(among, edges, boundsCenter(from.frame), from.id, direction)?.id;

  it("finds the Card beside, above and below, and none past the edge", () => {
    expect(next(a, "right")).toBe("b");
    expect(next(b, "left")).toBe("a");
    expect(next(b, "down")).toBe("c");
    expect(next(c, "up")).toBe("b");
    expect(next(a, "left")).toBeUndefined();
    expect(next(b, "right")).toBeUndefined();
  });

  it("prefers a linked Card over a nearer one", () => {
    const far = card("far", 1.3, 0);
    expect(next(a, "right", [], [a, b, far])).toBe("b");
    expect(next(a, "right", [{ id: "e", from: "a", to: "far" }], [a, b, far])).toBe("far");
    expect(next(a, "right", [{ id: "e", from: "far", to: "a" }], [a, b, far])).toBe("far");
  });
});

describe("cardInView", () => {
  it("counts a Card that fills the screen, even a little off, but not a panned or zoomed view", () => {
    const home = fit(b);
    expect(cardInView(cards, home, view, fit)).toBe(b);
    expect(cardInView(cards, panBy(home, 20, -20), view, fit)).toBe(b);
    expect(cardInView(cards, panBy(home, 90, 0), view, fit)).toBeNull();
    expect(cardInView(cards, panBy(home, 0, 120), view, fit)).toBeNull();
    expect(cardInView(cards, fitBounds({ x: 0, y: 0, w: 1000, h: 760 }, view), view, fit)).toBeNull();
    expect(cardInView([], home, view, fit)).toBeNull();
  });
});

describe("trackCardSwipe", () => {
  it("moves the Board as far as the finger and lands on the next Card", () => {
    const { move, end } = swipe(a, fit(a));
    const frame = move({ x: 100, y: 304 }, 400);
    expect(frame.camera.x - fit(a).x).toBeCloseTo(-100);
    expect(frame.camera.y).toBeCloseTo(fit(a).y);
    expect(frame).toMatchObject({ direction: "right", target: b, willLand: true });
    expect(end(1000).target).toBe(b);
  });

  it("stops at the next Card, however long the pull", () => {
    expect(swipe(a, fit(a)).move({ x: -900, y: 300 }, 0).camera).toEqual(fit(b));
  });

  it("springs back after a slow nudge but lands on a flick of the same length", () => {
    const slow = swipe(a, fit(a));
    slow.move({ x: 190, y: 300 }, 0);
    expect(slow.move({ x: 170, y: 300 }, 90).willLand).toBe(false);
    const rest = slow.end(500);
    expect(rest.target).toBeNull();
    expect(rest.velocity.vx).toBeCloseTo(0);

    const flick = swipe(a, fit(a));
    flick.move({ x: 190, y: 300 }, 0);
    flick.move({ x: 170, y: 300 }, 20);
    const { target, velocity } = flick.end(25);
    expect(target).toBe(b);
    expect(velocity.vx).toBeCloseTo(1000 / fit(a).z);
  });

  it("does not land when the finger heads back", () => {
    const { move, end } = swipe(a, fit(a));
    move({ x: 100, y: 300 }, 0);
    move({ x: 130, y: 300 }, 20);
    expect(end(25).target).toBeNull();
  });

  it("resists where there is no Card", () => {
    const { move, end } = swipe(a, fit(a));
    const frame = move({ x: 340, y: 300 }, 0);
    expect(frame).toMatchObject({ direction: "left", target: null, willLand: false });
    expect(frame.camera.x - fit(a).x).toBeCloseTo(35);
    expect(end(5).target).toBeNull();
    expect(swipe(a, fit(a)).move({ x: 200, y: 440 }, 0).camera.y - fit(a).y).toBeCloseTo(35);
  });

  it("follows a finger that settles on the other axis near the start", () => {
    const { move } = swipe(b, fit(b));
    expect(move({ x: 191, y: 300 }, 0).direction).toBe("right");
    expect(move({ x: 195, y: 270 }, 16)).toMatchObject({ direction: "down", target: c });
    expect(move({ x: 170, y: 295 }, 32)).toMatchObject({ direction: "right", target: null });
  });

  it("needs less travel downwards when the finger starts near the bottom", () => {
    const pull = { x: 200, y: 640 };
    expect(swipe(c, fit(c), { x: 200, y: 615 }).move({ x: 200, y: 645 }, 0)).toMatchObject({ direction: "up", target: b, willLand: true });
    expect(swipe(c, fit(c), { x: 200, y: 610 }).move(pull, 0).willLand).toBe(true);
    expect(swipe(c, fit(c)).move({ x: 200, y: 330 }, 0).willLand).toBe(false);
  });

  it("catches a moving Board without a jump and glides on under the finger", () => {
    const live = panBy(fit(b), 300, 0);
    const { move } = swipe(b, fit(b), start, live);
    expect(move({ x: 200, y: 300 }, 0).camera.x).toBeCloseTo(live.x);
    expect(move({ x: 200, y: 380 }, 16).camera.x).toBeCloseTo(fit(b).x);
  });

  it("starts from the middle of the view when no Card fills it", () => {
    const home = fitBounds({ x: 0, y: 0, w: 1000, h: 760 }, view);
    expect(swipe(null, home).move({ x: 100, y: 300 }, 0).target).toBe(b);
    expect(swipe(null, home).end(0)).toEqual({ target: null, velocity: { vx: 0, vy: 0, vz: 0 } });
  });
});
