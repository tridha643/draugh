import type { CanvasFrame, Card, Frame, InkShape, SectionAnchor } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { AnchorRect } from "./bridge";
import { lineVertices, translateShape } from "./rigging";
import { isClosedShape, inkShapeBounds } from "./riggingGeometry";
import { followInkBindings, isLineInk, snapTargets, targetMap } from "./snap";

export interface WatchedAnchor {
  readonly key: string;
  readonly selector: string;
  readonly textSnippet: string;
}

export interface CardAnchorLayout {
  readonly scrollTop: number;
  readonly rects: Readonly<Record<string, AnchorRect | null>>;
}

export function anchorKey(anchor: Pick<SectionAnchor, "selector" | "textSnippet">): string {
  return `${anchor.selector}\0${anchor.textSnippet ?? ""}`;
}

export function anchorSamplePoint(shape: InkShape, frame: Frame): Point {
  const b = inkShapeBounds(shape);
  const cx = b.x + b.w / 2 - frame.x;
  const cy = b.y + b.h / 2 - frame.y;
  return {
    x: Math.max(1, Math.min(Math.max(1, frame.w - 1), cx)),
    y: Math.max(1, Math.min(Math.max(1, frame.h - 1), cy)),
  };
}

export function buildSectionAnchor(
  shape: InkShape,
  frame: Frame,
  resolved: { readonly selector: string; readonly textSnippet?: string; readonly rect: AnchorRect; readonly scrollTop: number },
): SectionAnchor {
  const b = inkShapeBounds(shape);
  const localX = b.x - frame.x;
  const localY = b.y - frame.y;
  return {
    selector: resolved.selector,
    ...(resolved.textSnippet ? { textSnippet: resolved.textSnippet } : {}),
    offsetX: Math.round((localX - resolved.rect.x) * 10) / 10,
    offsetY: Math.round((localY - resolved.rect.y) * 10) / 10,
    fallbackDocX: Math.round(localX * 10) / 10,
    fallbackDocY: Math.round((localY + resolved.scrollTop) * 10) / 10,
  };
}

export function buildDocumentAnchor(shape: InkShape, frame: Frame, scrollTop: number): SectionAnchor {
  const b = inkShapeBounds(shape);
  const localX = b.x - frame.x;
  const localY = b.y - frame.y;
  return {
    selector: "body",
    offsetX: Math.round(localX * 10) / 10,
    offsetY: Math.round((localY + scrollTop) * 10) / 10,
    fallbackDocX: Math.round(localX * 10) / 10,
    fallbackDocY: Math.round((localY + scrollTop) * 10) / 10,
  };
}

export function shiftSectionAnchor(anchor: SectionAnchor, dx: number, dy: number): SectionAnchor {
  return {
    ...anchor,
    offsetX: Math.round((anchor.offsetX + dx) * 10) / 10,
    offsetY: Math.round((anchor.offsetY + dy) * 10) / 10,
    fallbackDocX: Math.round((anchor.fallbackDocX + dx) * 10) / 10,
    fallbackDocY: Math.round((anchor.fallbackDocY + dy) * 10) / 10,
  };
}

export function watchListsByCard(ink: readonly InkShape[]): Map<string, WatchedAnchor[]> {
  const lists = new Map<string, WatchedAnchor[]>();
  const seen = new Map<string, Set<string>>();
  for (const { cardId, sectionAnchor } of ink) {
    if (!cardId || !sectionAnchor) continue;
    const key = anchorKey(sectionAnchor);
    const keys = seen.get(cardId) ?? new Set<string>();
    if (keys.has(key)) continue;
    keys.add(key);
    seen.set(cardId, keys);
    const list = lists.get(cardId) ?? [];
    list.push({ key, selector: sectionAnchor.selector, textSnippet: sectionAnchor.textSnippet ?? "" });
    lists.set(cardId, list);
  }
  return lists;
}

function rectsOverlap(a: Bounds, b: Bounds): boolean {
  return a.x + a.w >= b.x && a.x <= b.x + b.w && a.y + a.h >= b.y && a.y <= b.y + b.h;
}

function pointInFrame(p: Point, frame: Frame): boolean {
  return p.x >= frame.x && p.x <= frame.x + frame.w && p.y >= frame.y && p.y <= frame.y + frame.h;
}

export function shapeLivesInsideCard(shape: InkShape, frame: Frame): boolean {
  if (isLineInk(shape)) {
    return lineVertices(shape).every((p) => pointInFrame(p, frame));
  }
  const b = inkShapeBounds(shape);
  return pointInFrame({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, frame);
}

function crossesCardBoundary(shape: InkShape, frame: Frame): boolean {
  if (!isLineInk(shape)) return false;
  const vertices = lineVertices(shape);
  const startInside = pointInFrame(vertices[0]!, frame);
  return vertices.some((p) => pointInFrame(p, frame) !== startInside);
}

export function resolveAnchoredShape(
  shape: InkShape,
  frame: Frame,
  layout: CardAnchorLayout | undefined,
): { readonly shape: InkShape; readonly dx: number; readonly dy: number; readonly visible: boolean } {
  const anchor = shape.sectionAnchor;
  if (!anchor) return { shape, dx: 0, dy: 0, visible: true };
  const b = inkShapeBounds(shape);
  const key = anchorKey(anchor);
  const rect = layout?.rects[key];
  const scrollTop = layout?.scrollTop ?? 0;
  const targetX = rect ? frame.x + rect.x + anchor.offsetX : frame.x + anchor.fallbackDocX;
  const targetY = rect ? frame.y + rect.y + anchor.offsetY : frame.y + anchor.fallbackDocY - scrollTop;
  const dx = Math.round((targetX - b.x) * 10) / 10;
  const dy = Math.round((targetY - b.y) * 10) / 10;
  const shifted = dx === 0 && dy === 0 ? shape : translateShape(shape, dx, dy);
  const sb: Bounds = dx === 0 && dy === 0 ? b : { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  return { shape: shifted, dx, dy, visible: rectsOverlap(sb, frame) };
}

export function resolveShapeForDeepDive(shape: InkShape, layout: CardAnchorLayout | undefined): InkShape | null {
  const anchor = shape.sectionAnchor;
  if (!anchor) return null;
  const b = inkShapeBounds(shape);
  const rect = layout?.rects[anchorKey(anchor)];
  const scrollTop = layout?.scrollTop ?? 0;
  const targetX = rect ? rect.x + anchor.offsetX : anchor.fallbackDocX;
  const targetY = rect ? rect.y + anchor.offsetY : anchor.fallbackDocY - scrollTop;
  const dx = Math.round((targetX - b.x) * 10) / 10;
  const dy = Math.round((targetY - b.y) * 10) / 10;
  return dx === 0 && dy === 0 ? shape : translateShape(shape, dx, dy);
}

export function resolveBoardInk(
  ink: readonly InkShape[],
  cards: readonly Card[],
  layouts: ReadonlyMap<string, CardAnchorLayout>,
  frames: readonly CanvasFrame[] = [],
): {
  readonly ink: readonly InkShape[];
  readonly hiddenIds: ReadonlySet<string>;
  readonly clippedIds: ReadonlySet<string>;
  readonly clippedCardIds: ReadonlySet<string>;
} {
  let hasAnchored = false;
  for (const s of ink) {
    if (s.cardId && s.sectionAnchor) {
      hasAnchored = true;
      break;
    }
  }
  if (!hasAnchored) return { ink, hiddenIds: new Set(), clippedIds: new Set(), clippedCardIds: new Set() };

  const byId = new Map(cards.map((c) => [c.id, c]));
  const hiddenIds = new Set<string>();
  const clippedIds = new Set<string>();
  const clippedCardIds = new Set<string>();
  const anchoredMoved = new Set<string>();
  const resolved = ink.map((s) => {
    if (!s.cardId || !s.sectionAnchor) return s;
    const card = byId.get(s.cardId);
    if (!card) return s;
    if (crossesCardBoundary(s, card.frame)) return s;
    const out = resolveAnchoredShape(s, card.frame, layouts.get(card.id));
    if (crossesCardBoundary(out.shape, card.frame)) return s;
    clippedIds.add(s.id);
    clippedCardIds.add(card.id);
    if (out.dx !== 0 || out.dy !== 0) anchoredMoved.add(s.id);
    if (!out.visible) hiddenIds.add(s.id);
    return out.shape;
  });

  const needsFollow =
    anchoredMoved.size > 0 &&
    resolved.some(
      (s) =>
        isLineInk(s) &&
        !clippedIds.has(s.id) &&
        ((s.startBinding?.targetKind === "shape" && anchoredMoved.has(s.startBinding.targetId)) ||
          (s.endBinding?.targetKind === "shape" && anchoredMoved.has(s.endBinding.targetId))),
    );
  const finalInk = needsFollow
    ? followInkBindings(resolved, targetMap(snapTargets({ cards, frames, ink: resolved })), clippedIds)
    : resolved;

  return { ink: finalInk, hiddenIds, clippedIds, clippedCardIds };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function fitSectionShape(shape: InkShape, frame: Frame, layout: CardAnchorLayout | undefined): InkShape | null {
  const anchor = shape.sectionAnchor;
  if (!anchor || anchor.fitPadding === undefined) return null;
  if (!isClosedShape(shape)) return null;
  const rect = layout?.rects[anchorKey(anchor)];
  if (!rect || !layout) return null;
  const pad = anchor.fitPadding;
  const { fitPadding: _fit, ...measured } = anchor;
  const x = round1(frame.x + rect.x - pad);
  const y = round1(frame.y + rect.y - pad);
  return {
    ...shape,
    x1: x,
    y1: y,
    x2: round1(x + rect.w + pad * 2),
    y2: round1(y + rect.h + pad * 2),
    sectionAnchor: {
      ...measured,
      offsetX: -pad,
      offsetY: -pad,
      fallbackDocX: round1(rect.x - pad),
      fallbackDocY: round1(rect.y + layout.scrollTop - pad),
    },
  };
}

export function fitSectionShapes(ink: readonly InkShape[], cards: readonly Card[], layouts: ReadonlyMap<string, CardAnchorLayout>): InkShape[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return ink.flatMap((s) => {
    const card = s.cardId && s.sectionAnchor?.fitPadding !== undefined ? byId.get(s.cardId) : undefined;
    const fitted = card ? fitSectionShape(s, card.frame, layouts.get(card.id)) : null;
    return fitted ? [fitted] : [];
  });
}

export function supportsSectionAnchor(card: Pick<Card, "kind">): boolean {
  return card.kind !== "x-post" && card.kind !== "image" && card.kind !== "trace";
}

type CardAtPoint = (cards: readonly Card[], p: Point) => Card | null | undefined;

function cardHolding(shape: InkShape, cards: readonly Card[], cardAtPoint: CardAtPoint): Card | null {
  const b = inkShapeBounds(shape);
  const hit = cardAtPoint(cards, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
  return hit && shapeLivesInsideCard(shape, hit.frame) ? hit : null;
}

function dropAnchor(moved: InkShape, orig: InkShape, visual: InkShape, card: Card | null): InkShape {
  const link = card ? { cardId: card.id } : {};
  if (!orig.sectionAnchor && !orig.cardId) return card ? { ...moved, ...link } : moved;
  const { cardId: _c, sectionAnchor: _a, ...rest } = visual;
  return { ...rest, ...link } as InkShape;
}

export function reconcileMovedAnchors(
  shapes: readonly InkShape[],
  baseShapes: readonly InkShape[],
  cards: readonly Card[],
  movedCardIds: ReadonlySet<string>,
  movedInkIds: ReadonlySet<string>,
  dx: number,
  dy: number,
  layouts: ReadonlyMap<string, CardAnchorLayout>,
  cardAtPoint: CardAtPoint,
): { readonly shapes: readonly InkShape[]; readonly reanchor: readonly { readonly shape: InkShape; readonly card: Card }[] } {
  if (movedInkIds.size === 0) return { shapes, reanchor: [] };
  const baseById = new Map(baseShapes.map((s) => [s.id, s]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const reanchor: { readonly shape: InkShape; readonly card: Card }[] = [];

  const next = shapes.map((s) => {
    if (!movedInkIds.has(s.id)) return s;
    const orig = baseById.get(s.id) ?? s;
    if (orig.cardId && movedCardIds.has(orig.cardId)) return s;

    const prevCard = orig.cardId ? cardById.get(orig.cardId) : undefined;
    const visualBefore = orig.sectionAnchor && prevCard ? resolveAnchoredShape(orig, prevCard.frame, layouts.get(prevCard.id)).shape : orig;
    const visual = translateShape(visualBefore, dx, dy);
    const card = cardHolding(visual, cards, cardAtPoint);
    if (!card || !supportsSectionAnchor(card)) return dropAnchor(s, orig, visual, card);

    if (orig.cardId === card.id && orig.sectionAnchor) {
      reanchor.push({ shape: visual, card });
      return { ...s, sectionAnchor: shiftSectionAnchor(orig.sectionAnchor, dx, dy) };
    }
    const scrollTop = layouts.get(card.id)?.scrollTop ?? 0;
    const updated: InkShape = { ...visual, cardId: card.id, sectionAnchor: buildDocumentAnchor(visual, card.frame, scrollTop) };
    reanchor.push({ shape: updated, card });
    return updated;
  });

  return { shapes: next, reanchor };
}
