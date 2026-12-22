import { describe, expect, it } from "vitest";
import type { Board, Card, Frame } from "../types";
import { AUTOFIT_SYNC_MS, autoFitTarget, fitToContent, isAutoFitKind, isAutoHeight, isOverflowing, lockResizedHeights } from "./sizing";
import { AUTOFIT_HYSTERESIS_PX, CARD_SIZE_POLICY, clampAutoHeight, snapHeight } from "../../../src/domain/card-sizing";

const card = (id: string, frame: Partial<Frame> = {}, kind: Card["kind"] = "md"): Card => ({
  id,
  kind,
  title: id,
  rev: 1,
  order: 0,
  frame: { x: 0, y: 0, w: 560, h: 200, heightMode: "auto", ...frame },
});
const board = (cards: Card[]): Board => ({ cards, frames: [], edges: [], marks: [], ink: [], primitives: [], seq: 0 });

describe("sizing envelopes", () => {
  it("mirrors the server's per-kind widths and height envelopes", () => {
    expect(CARD_SIZE_POLICY.md).toMatchObject({ w: 560, minH: 140, maxH: 880 });
    expect(CARD_SIZE_POLICY.diff).toMatchObject({ w: 680, minH: 140, maxH: 760 });
    expect(CARD_SIZE_POLICY.html).toMatchObject({ w: 640, minH: 160, maxH: 1400 });
    expect(CARD_SIZE_POLICY["x-post"]).toMatchObject({ w: 440, minH: 180, maxH: 680 });
    expect(CARD_SIZE_POLICY.code).toMatchObject({ w: 640, minH: 96, maxH: 900 });
    expect(CARD_SIZE_POLICY.terminal).toMatchObject({ w: 680, minH: 96, maxH: 760 });
    expect(CARD_SIZE_POLICY.json).toMatchObject({ w: 560, minH: 96, maxH: 880 });
    expect(CARD_SIZE_POLICY.trace).toMatchObject({ w: 520, minH: 120, maxH: 720 });
    expect(AUTOFIT_HYSTERESIS_PX).toBe(4);
    expect(AUTOFIT_SYNC_MS).toBe(500);
  });

  it("snaps to 4px and clamps into the kind envelope", () => {
    expect([1, 4, 5].map(snapHeight)).toEqual([4, 4, 8]);
    expect(clampAutoHeight("md", 50)).toBe(140);
    expect(clampAutoHeight("md", 301)).toBe(304);
    expect(clampAutoHeight("diff", 5000)).toBe(760);
    expect(clampAutoHeight("html", 5000)).toBe(1400);
  });

  it("auto-fits only auto cards of content kinds; an absent mode is fixed", () => {
    expect(["md", "diff", "html", "x-post", "trace", "image", "shader", "code", "terminal", "json"].map((k) => isAutoFitKind(k as Card["kind"]))).toEqual([true, true, true, true, true, false, false, true, true, true]);
    expect(isAutoHeight(card("a"))).toBe(true);
    expect(isAutoHeight(card("a", { heightMode: undefined }))).toBe(false);
    expect(isAutoHeight(card("a", { heightMode: "fixed" }))).toBe(false);
    expect(isAutoHeight(card("a", {}, "image"))).toBe(false);
  });
});

describe("autoFitTarget", () => {
  it("grows and shrinks an auto card to its snapped, clamped content height", () => {
    expect(autoFitTarget(card("a"), 401)).toBe(404);
    expect(autoFitTarget(card("a", { h: 600 }), 150)).toBe(152);
    expect(autoFitTarget(card("a"), 2000)).toBe(880);
  });

  it("ignores sub-4px jitter, fixed cards, and empty reports", () => {
    expect(autoFitTarget(card("a", { h: 202 }), 203)).toBeNull();
    expect(autoFitTarget(card("a", { h: 200 }), 201)).toBe(204);
    expect(autoFitTarget(card("a", { heightMode: "fixed" }), 400)).toBeNull();
    expect(autoFitTarget(card("a"), 0)).toBeNull();
  });

  it("fits above the nearest lower card including its title and keeps excess content scrollable", () => {
    const above = card("a", { x: -100, y: -50 });
    const cards = [above, card("far", { y: 590 }), card("near", { x: 459, y: 373.5 })];
    const h = autoFitTarget(above, 700, board(cards));
    expect(h).toBe(380);
    expect(isOverflowing(h!, 700)).toBe(true);
    expect(autoFitTarget(card("a", { ...above.frame, h: 380 }), 700, board(cards))).toBeNull();
    expect(autoFitTarget(above, 150, board(cards))).toBe(152);
  });

  it("keeps frames, rotated drawings and temporary overlays clear while bound arrows follow growth", () => {
    const a = card("a");
    const layout = board([a]);
    const box = { id: "diagram", x: 0, y: 520, w: 300, h: 80 };
    expect(autoFitTarget(a, 800, { ...layout, frames: [{ ...box, name: "Map" }] })).toBe(476);
    expect(autoFitTarget(a, 800, { ...layout, primitives: [{ ...box, kind: "rect", color: "#123456" }] })).toBe(476);
    const rect = { id: "box", seed: 1, kind: "rect" as const, x1: 0, y1: 520, x2: 300, y2: 600 };
    expect(autoFitTarget(a, 800, { ...layout, ink: [{ ...rect, rotation: Math.PI / 2 }] })).toBe(368);
    expect(autoFitTarget(a, 800, { ...layout, ink: [{ ...rect, kind: "arrow", y1: 200, startBinding: { targetKind: "card", targetId: "a", anchor: "s" } }] })).toBe(800);
  });

  it("leaves existing overlaps and edge-adjacent columns alone, without shrinking to create a gap", () => {
    const above = card("a");
    const beside = [card("left", { x: -560, y: 260 }), card("right", { x: 560, y: 260 })];
    expect(autoFitTarget(above, 600, board([...beside, card("overlaid", { y: 190 })]))).toBe(600);
    expect(autoFitTarget(above, 600, board([card("touching", { y: 200 })]))).toBeNull();
    expect(autoFitTarget(card("tiny", { h: 84 }), 600, board([card("below", { y: 168 })]))).toBeNull();
  });
});

describe("isOverflowing", () => {
  it("flags content more than 8px taller than the card", () => {
    expect(isOverflowing(400, 409)).toBe(true);
    expect(isOverflowing(400, 408)).toBe(false);
    expect(isOverflowing(400, undefined)).toBe(false);
  });
});

describe("lockResizedHeights", () => {
  const base = board([card("a"), card("b", { heightMode: "fixed" }), card("c")]);
  const resized = (h: number, w = 560): Board => ({
    ...base,
    cards: base.cards.map((c) => (c.id === "c" ? c : { ...c, frame: { ...c.frame, h, w } })),
  });

  it("locks every card whose height a vertical handle changed", () => {
    for (const handle of ["n", "s", "nw", "ne", "sw", "se"] as const) {
      const next = lockResizedHeights(base, resized(300), handle);
      expect(next.cards.map((c) => c.frame.heightMode)).toEqual(["fixed", "fixed", "auto"]);
    }
  });

  it("keeps auto on pure horizontal drags and when the height did not change", () => {
    const wide = resized(200, 800);
    expect(lockResizedHeights(base, wide, "e")).toBe(wide);
    expect(lockResizedHeights(base, wide, "w")).toBe(wide);
    expect(lockResizedHeights(base, wide, "se")).toBe(wide);
  });
});

describe("fitToContent", () => {
  it("snaps back to auto at the measured height, or keeps h when nothing was measured", () => {
    const fixed = card("a", { h: 700, heightMode: "fixed" });
    expect(fitToContent(fixed, 301).frame).toEqual({ ...fixed.frame, h: 304, heightMode: "auto" });
    expect(fitToContent(fixed, undefined).frame).toEqual({ ...fixed.frame, heightMode: "auto" });
    const short = card("b", { heightMode: "fixed" });
    expect(fitToContent(short, 800, board([short, card("next", { y: 520 })])).frame).toEqual({ ...short.frame, h: 476, heightMode: "auto" });
  });
});
