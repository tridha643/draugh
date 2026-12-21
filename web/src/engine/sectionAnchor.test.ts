import { describe, expect, it } from "vitest";
import type { Card, Frame, InkShape } from "../types";
import {
  anchorKey,
  anchorSamplePoint,
  buildDocumentAnchor,
  buildSectionAnchor,
  fitSectionShape,
  fitSectionShapes,
  reconcileMovedAnchors,
  resolveAnchoredShape,
  resolveBoardInk,
  resolveShapeForDeepDive,
  shapeLivesInsideCard,
  shiftSectionAnchor,
  supportsSectionAnchor,
  watchListsByCard,
  type CardAnchorLayout,
} from "./sectionAnchor";
import { cardAt } from "./interaction";

const makeCard = (id: string, frame: Frame, kind: Card["kind"] = "html"): Card => ({
  id,
  kind,
  title: id,
  rev: 1,
  frame,
  order: 0,
});

const rectShape = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<InkShape> = {}): InkShape =>
  ({ id, seed: 1, kind: "rect", x1, y1, x2, y2, ...extra }) as InkShape;

describe("agent section fitting", () => {
  const frame: Frame = { x: 100, y: 100, w: 600, h: 400 };
  const pinned = { selector: "#chart", textSnippet: "Revenue", offsetX: -8, offsetY: -8, fallbackDocX: 0, fallbackDocY: 0, fitPadding: 8 };
  const shape = rectShape("an-1", 100, 100, 260, 148, { cardId: "a", sectionAnchor: pinned });
  const key = anchorKey(pinned);
  const layout: CardAnchorLayout = { scrollTop: 30, rects: { [key]: { x: 24, y: 80, w: 200, h: 40 } } };

  it("fits a pinned box to its element's live rect plus padding and drops fitPadding", () => {
    expect(fitSectionShape(shape, frame, layout)).toEqual({
      ...shape,
      x1: 116,
      y1: 172,
      x2: 332,
      y2: 228,
      sectionAnchor: { selector: "#chart", textSnippet: "Revenue", offsetX: -8, offsetY: -8, fallbackDocX: 16, fallbackDocY: 102 },
    });
  });

  it("waits for a measured element and skips non-box or already measured shapes", () => {
    expect(fitSectionShape(shape, frame, undefined)).toBeNull();
    expect(fitSectionShape(shape, frame, { scrollTop: 0, rects: { [key]: null } })).toBeNull();
    const { fitPadding: _fit, ...measured } = pinned;
    expect(fitSectionShape({ ...shape, sectionAnchor: measured }, frame, layout)).toBeNull();
    const text = { id: "t", seed: 1, kind: "text", x: 0, y: 0, text: "x", size: 16, sectionAnchor: pinned } as InkShape;
    expect(fitSectionShape(text, frame, layout)).toBeNull();
    expect(fitSectionShape({ ...shape, kind: "ellipse" } as InkShape, frame, layout)).toMatchObject({ kind: "ellipse", x1: 116 });
  });

  it("fits every measured pinned box on its own card only", () => {
    const cards = [makeCard("a", frame)];
    const layouts = new Map([["a", layout]]);
    const loose = rectShape("free", 0, 0, 1, 1, { sectionAnchor: pinned });
    const orphan = rectShape("orphan", 0, 0, 1, 1, { cardId: "gone", sectionAnchor: pinned });
    const plain = rectShape("plain", 0, 0, 1, 1, { cardId: "a" });
    const fitted = fitSectionShapes([shape, loose, orphan, plain], cards, layouts);
    expect(fitted.map((s) => s.id)).toEqual(["an-1"]);
  });
});

describe("sectionAnchor", () => {
  const frame: Frame = { x: 100, y: 100, w: 600, h: 400 };

  it("captures selector, textSnippet, element offsets, and scroll fallback", () => {
    const shape = rectShape("s1", 160, 220, 320, 290);
    const anchor = buildSectionAnchor(shape, frame, {
      selector: "#pricing",
      textSnippet: "Pricing tiers",
      rect: { x: 24, y: 80, w: 552, h: 200 },
      scrollTop: 300,
    });
    expect(anchor).toEqual({
      selector: "#pricing",
      textSnippet: "Pricing tiers",
      offsetX: 36,
      offsetY: 40,
      fallbackDocX: 60,
      fallbackDocY: 420,
    });
  });

  it("tracks DOM section movement across scroll, reflow, and upstream insertions", () => {
    const base = rectShape("s1", 160, 220, 320, 290, { cardId: "c1" });
    const anchor = buildSectionAnchor(base, frame, {
      selector: "#pricing",
      textSnippet: "Pricing tiers",
      rect: { x: 24, y: 80, w: 552, h: 200 },
      scrollTop: 0,
    });
    const anchored: InkShape = { ...base, sectionAnchor: anchor };
    const key = anchorKey(anchor);

    // Scrolled down 150px + upstream section inserted (+90px) => element now at y = 20
    const scrolled = resolveAnchoredShape(anchored, frame, {
      scrollTop: 150,
      rects: { [key]: { x: 24, y: 20, w: 552, h: 200 } },
    });
    expect(scrolled.visible).toBe(true);
    expect(scrolled.dx).toBe(0);
    expect(scrolled.dy).toBe(-60);
    expect(scrolled.shape.kind === "rect" && scrolled.shape.y1).toBe(160);

    // Scrolled completely past the top edge of the card => marked not visible
    const offTop = resolveAnchoredShape(anchored, frame, {
      scrollTop: 500,
      rects: { [key]: { x: 24, y: -320, w: 552, h: 200 } },
    });
    expect(offTop.visible).toBe(false);
  });

  it("falls back to document scroll offset when the anchored selector is removed", () => {
    const base = rectShape("s1", 160, 220, 320, 290, { cardId: "c1" });
    const anchor = buildSectionAnchor(base, frame, {
      selector: "#removed",
      rect: { x: 24, y: 80, w: 552, h: 200 },
      scrollTop: 100,
    });
    const anchored: InkShape = { ...base, sectionAnchor: anchor };
    const out = resolveAnchoredShape(anchored, frame, {
      scrollTop: 220,
      rects: { [anchorKey(anchor)]: null },
    });
    // localY at capture was 120, scrollTop was 100 => fallbackDocY = 220; at scrollTop 220 => localY = 0 => world y = 100
    expect(out.shape.kind === "rect" && out.shape.y1).toBe(100);
    expect(out.visible).toBe(true);
  });

  it("resolves shapes into Deep Dive local coordinates (0, 0) across width changes", () => {
    const base = rectShape("s1", 160, 220, 320, 290, { cardId: "c1" });
    const anchor = buildSectionAnchor(base, frame, {
      selector: "#section-2",
      rect: { x: 24, y: 80, w: 552, h: 200 },
      scrollTop: 0,
    });
    const anchored: InkShape = { ...base, sectionAnchor: anchor };
    const inDive = resolveShapeForDeepDive(anchored, {
      scrollTop: 40,
      rects: { [anchorKey(anchor)]: { x: 80, y: 150, w: 960, h: 120 } },
    });
    expect(inDive?.kind === "rect" && inDive.x1).toBe(116); // 80 + offsetX(36)
    expect(inDive?.kind === "rect" && inDive.y1).toBe(190); // 150 + offsetY(40)
  });

  it("deduplicates watch lists per card and resolves board ink with hidden scrolled shapes", () => {
    const card = makeCard("c1", frame);
    const a = buildDocumentAnchor(rectShape("s1", 120, 140, 220, 180), frame, 0);
    const s1 = rectShape("s1", 120, 140, 220, 180, { cardId: "c1", sectionAnchor: a });
    const s2 = rectShape("s2", 120, 140, 220, 180, { cardId: "c1", sectionAnchor: a });
    const free = rectShape("s3", 900, 100, 980, 180);
    const lists = watchListsByCard([s1, s2, free, { ...s1, cardId: "c2" }]);
    expect([...lists.keys()]).toEqual(["c1", "c2"]);
    expect(lists.get("c1")).toHaveLength(1);
    expect(lists.get("c2")).toEqual(lists.get("c1"));

    const layouts = new Map<string, CardAnchorLayout>([
      ["c1", { scrollTop: 300, rects: { [anchorKey(a)]: { x: 0, y: -300, w: 600, h: 1000 } } }],
    ]);
    const res = resolveBoardInk([s1, free], [card], layouts);
    expect(res.clippedCardIds.has("c1")).toBe(true);
    expect(res.hiddenIds.has("s1")).toBe(true);
    expect(res.hiddenIds.has("s3")).toBe(false);
  });

  it("reconciles shapes dragged inside a card, onto another card, or off into free canvas space", () => {
    const c1 = makeCard("c1", frame);
    const c2 = makeCard("c2", { x: 800, y: 100, w: 500, h: 400 });
    const base = rectShape("s1", 160, 220, 260, 280, { cardId: "c1" });
    const anchor = buildSectionAnchor(base, c1.frame, {
      selector: "#sec-a",
      rect: { x: 20, y: 80, w: 560, h: 120 },
      scrollTop: 100,
    });
    const s1: InkShape = { ...base, sectionAnchor: anchor };
    const layouts = new Map<string, CardAnchorLayout>([
      ["c1", { scrollTop: 200, rects: { [anchorKey(anchor)]: { x: 20, y: -20, w: 560, h: 120 } } }],
    ]);

    // 1. Dragged along with its own card => anchor unchanged
    const withCard = reconcileMovedAnchors([s1], [s1], [c1, c2], new Set(["c1"]), new Set(["s1"]), 50, 50, layouts, cardAt);
    expect(withCard.shapes[0]?.sectionAnchor).toEqual(anchor);
    expect(withCard.reanchor).toHaveLength(0);

    // 2. Dragged within the same card => anchor shifted and scheduled for reanchor
    const inside = reconcileMovedAnchors([s1], [s1], [c1, c2], new Set(), new Set(["s1"]), 30, 40, layouts, cardAt);
    expect(inside.shapes[0]?.sectionAnchor).toEqual(shiftSectionAnchor(anchor, 30, 40));
    expect(inside.reanchor).toHaveLength(1);

    // 3. Dragged completely off all cards => visual offset baked and cardId/sectionAnchor cleared
    const off = reconcileMovedAnchors([s1], [s1], [c1, c2], new Set(), new Set(["s1"]), 0, 500, layouts, cardAt);
    expect(off.shapes[0]?.cardId).toBeUndefined();
    expect(off.shapes[0]?.sectionAnchor).toBeUndefined();
    // visual y1 before drag was 100 + (-20) + 40 = 120; +500 drag => 620
    expect(off.shapes[0]?.kind === "rect" && off.shapes[0].y1).toBe(620);
  });

  it("clamps anchor sample points inside card bounds and filters anchorable card kinds", () => {
    const sample = anchorSamplePoint(rectShape("s", 50, 50, 150, 150), frame);
    expect(sample).toEqual({ x: 1, y: 1 });
    expect(supportsSectionAnchor(makeCard("h", frame, "html"))).toBe(true);
    expect(supportsSectionAnchor(makeCard("m", frame, "md"))).toBe(true);
    expect(supportsSectionAnchor(makeCard("d", frame, "diff"))).toBe(true);
    expect(supportsSectionAnchor(makeCard("x", frame, "x-post"))).toBe(false);
    expect(supportsSectionAnchor(makeCard("i", frame, "image"))).toBe(false);
    expect(supportsSectionAnchor(makeCard("t", frame, "trace"))).toBe(false);
  });

  it("never clips cross-boundary callout arrows and keeps bound arrows glued as anchored shapes scroll", () => {
    const card = makeCard("c1", frame);
    const insideArrow: InkShape = { id: "a-in", seed: 1, kind: "arrow", x1: 140, y1: 140, x2: 300, y2: 240 };
    const crossArrow: InkShape = { id: "a-out", seed: 1, kind: "arrow", x1: 300, y1: 420, x2: 180, y2: 640 };
    expect(shapeLivesInsideCard(insideArrow, frame)).toBe(true);
    expect(shapeLivesInsideCard(crossArrow, frame)).toBe(false);

    // Anchored rect inside card + free arrow bound to its south port pointing out into the canvas
    const baseRect = rectShape("r1", 160, 220, 360, 320, { cardId: "c1" });
    const anchor = buildSectionAnchor(baseRect, frame, {
      selector: "#sec-2",
      rect: { x: 20, y: 100, w: 560, h: 140 },
      scrollTop: 0,
    });
    const anchoredRect: InkShape = { ...baseRect, sectionAnchor: anchor };
    const calloutArrow: InkShape = {
      id: "arrow-callout",
      seed: 2,
      kind: "arrow",
      x1: 260,
      y1: 320,
      x2: 200,
      y2: 620,
      startBinding: { targetKind: "shape", targetId: "r1", anchor: "s" },
    };
    // Legacy cross-boundary arrow that previously got saved with a stale sectionAnchor
    const legacyArrow: InkShape = {
      ...crossArrow,
      cardId: "c1",
      sectionAnchor: buildDocumentAnchor(crossArrow, frame, 0),
    };

    // Scroll #sec-2 up by 60px (y: 100 -> 40)
    const layouts = new Map<string, CardAnchorLayout>([
      ["c1", { scrollTop: 60, rects: { [anchorKey(anchor)]: { x: 20, y: 40, w: 560, h: 140 } } }],
    ]);
    const res = resolveBoardInk([anchoredRect, calloutArrow, legacyArrow], [card], layouts);
    expect(res.clippedIds.has("r1")).toBe(true);
    expect(res.clippedIds.has("arrow-callout")).toBe(false);
    expect(res.clippedIds.has("a-out")).toBe(false);

    // Callout arrow's bound start endpoint moved up 60px with r1's south port (320 -> 260), tail stayed at y=620
    const resolvedArrow = res.ink.find((s) => s.id === "arrow-callout");
    expect(resolvedArrow?.kind === "arrow" && resolvedArrow.y1).toBe(260);
    expect(resolvedArrow?.kind === "arrow" && resolvedArrow.y2).toBe(620);
  });
});
