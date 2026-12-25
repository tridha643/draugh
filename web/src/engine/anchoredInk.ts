import type { CanvasFrame, Card, Frame, InkShape, SectionAnchor } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import type { AnchorRect } from "./elementCaps";
import { lineVertices } from "./lineHandles";
import { translateShape } from "./translateSelection";
import { containsPoint, boundsIntersect } from "./planeGeometry";
import { isClosedShape } from "./rigShapes";
import { inkShapeBounds } from "./inkShapeBounds";
import { followInkBindings } from "./followBindings";
import { isLineInk } from "./lineBindings";
import { snapTargets, targetMap } from "./snapTargets";

export interface CardAnchorLayout {
  readonly scrollTop: number;
  readonly rects: Readonly<Record<string, AnchorRect | null>>;
}

export function anchorKey(anchor: Pick<SectionAnchor, "selector" | "textSnippet">): string {
  return `${anchor.selector}\0${anchor.textSnippet ?? ""}`;
}

function crossesCardBoundary(shape: InkShape, frame: Frame): boolean {
  if (!isLineInk(shape)) return false;
  const vertices = lineVertices(shape);
  const startInside = containsPoint(frame, vertices[0]!);
  return vertices.some((p) => containsPoint(frame, p) !== startInside);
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
  if (dx === 0 && dy === 0) return { shape, dx, dy, visible: boundsIntersect(b, frame) };
  const shifted = translateShape(shape, dx, dy);
  const sb: Bounds = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  return { shape: shifted, dx, dy, visible: boundsIntersect(sb, frame) };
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
