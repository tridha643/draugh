import type { Card, InkPoint, InkShape } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { buildDocumentAnchor, supportsSectionAnchor } from "./sectionAnchor";

/** The card Deep Dive shows: `diveId` while that card is on the board, `null` once it is deleted. */
export const liveDiveId = (diveId: string | null, cards: readonly Pick<Card, "id">[]): string | null =>
  diveId !== null && cards.some((c) => c.id === diveId) ? diveId : null;

/** Cards whose Deep Dive can carry red-pen ink back to the board: live documents and images. */
export const canDiveInk = (card: Pick<Card, "kind">): boolean => supportsSectionAnchor(card) || card.kind === "image";

/** Step keys in Deep Dive. Plain arrows and brackets walk the cards; Alt+arrows walk the tree and the visit history. */
export type DiveKeyAction = "prev" | "next" | "parent" | "child" | "back" | "undo" | "scroll-up" | "scroll-down";

interface DiveKey {
  readonly key: string;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * `editing` is true while the keystroke belongs to a text field or an open menu: those keep every key.
 * ArrowUp and ArrowDown scroll the artifact, so only Left / Right (or `[` / `]`) step between cards.
 */
export function diveKeyAction(e: DiveKey, editing: boolean): DiveKeyAction | null {
  if (editing) return null;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z") return "undo";
  if (e.metaKey || e.ctrlKey) return null;
  if (e.altKey) {
    if (e.key === "ArrowLeft") return "back";
    if (e.key === "ArrowUp") return "parent";
    if (e.key === "ArrowDown") return "child";
    return null;
  }
  if (e.key === "[" || e.key === "ArrowLeft") return "prev";
  if (e.key === "]" || e.key === "ArrowRight") return "next";
  if (e.key === "ArrowUp") return "scroll-up";
  if (e.key === "ArrowDown") return "scroll-down";
  return null;
}

/**
 * A red-pen stroke drawn in Deep Dive as board ink. `points` are px inside the Deep Dive artifact; the stroke is pinned
 * to the card's document at `scrollTop`, so it rides the content while it scrolls there and lands on the same spot of
 * the board card.
 */
export function diveStroke(card: Pick<Card, "id" | "kind" | "frame">, points: readonly InkPoint[], scrollTop: number, id: string, seed: number, size: number): InkShape {
  const world = points.map(([x, y, p]): InkPoint => [card.frame.x + x, card.frame.y + y, p]);
  const shape: InkShape = { id, seed, kind: "stroke", size, points: world, cardId: card.id };
  return supportsSectionAnchor(card) ? { ...shape, sectionAnchor: buildDocumentAnchor(shape, card.frame, scrollTop) } : shape;
}

/** The box an `object-fit: contain` image of `natural` size paints inside `box`; `box` itself until the size is known. */
export function containBox(box: Bounds, natural: { readonly w: number; readonly h: number }): Bounds {
  if (natural.w <= 0 || natural.h <= 0 || box.w <= 0 || box.h <= 0) return box;
  const scale = Math.min(box.w / natural.w, box.h / natural.h);
  const w = natural.w * scale;
  const h = natural.h * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/**
 * A stroke drawn over the Deep Dive image, as board ink on the card's own picture: `from` is the painted image in Deep
 * Dive px and `to` the same picture in world units, so the stroke marks the same pixels at either size.
 */
export function diveImageStroke(cardId: string, points: readonly InkPoint[], from: Bounds, to: Bounds, id: string, seed: number, size: number): InkShape {
  const scale = to.w / from.w;
  const world = points.map(([x, y, p]): InkPoint => [to.x + (x - from.x) * scale, to.y + (y - from.y) * scale, p]);
  return { id, seed, kind: "stroke", size: size * scale, points: world, cardId };
}

/** SVG transform that paints world ink on `from` (the card's picture) over `to` (the same picture in Deep Dive). */
export function boxTransform(from: Bounds, to: Bounds): string {
  const scale = to.w / from.w;
  return `translate(${to.x - from.x * scale} ${to.y - from.y * scale}) scale(${scale})`;
}
