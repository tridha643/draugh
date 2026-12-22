import type { Card, Frame, InkShape, SectionAnchor } from "../types";
import type { Point } from "../../../src/domain/geo";
import type { AnchorRect } from "./elementCaps";
import { lineVertices } from "./lineHandles";
import { translateShape } from "./translateSelection";
import { containsPoint } from "./planeGeometry";
import { inkShapeBounds } from "./inkShapeBounds";
import { isLineInk } from "./lineBindings";
import { type CardAnchorLayout, anchorKey, resolveAnchoredShape } from "./anchoredInk";

export interface WatchedAnchor {
  readonly key: string;
  readonly selector: string;
  readonly textSnippet: string;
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

export function shapeLivesInsideCard(shape: InkShape, frame: Frame): boolean {
  if (isLineInk(shape)) {
    return lineVertices(shape).every((p) => containsPoint(frame, p));
  }
  const b = inkShapeBounds(shape);
  return containsPoint(frame, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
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
