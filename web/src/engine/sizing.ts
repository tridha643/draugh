import type { Board, Card, CardKind, HeightMode } from "../types";
import type { RigHandle } from "./rigging";

/**
 * Per-kind card size envelope, mirrored from the server's `src/domain/sizing.ts`. `auto` cards keep their
 * height inside `[minH, maxH]`; width never changes on its own.
 */
interface SizePolicy {
  readonly w: number;
  readonly minH: number;
  readonly maxH: number;
}

export const CARD_SIZE_POLICY: Readonly<Record<CardKind, SizePolicy>> = {
  md: { w: 560, minH: 140, maxH: 880 },
  diff: { w: 680, minH: 140, maxH: 760 },
  html: { w: 640, minH: 160, maxH: 1400 },
  "x-post": { w: 440, minH: 180, maxH: 680 },
  image: { w: 560, minH: 48, maxH: 560 },
  shader: { w: 520, minH: 360, maxH: 360 },
  code: { w: 640, minH: 96, maxH: 900 },
  terminal: { w: 680, minH: 96, maxH: 760 },
  json: { w: 560, minH: 96, maxH: 880 },
  trace: { w: 520, minH: 120, maxH: 720 },
};

/** Height changes smaller than this are noise (1-2px font reflow); auto-fit and the server both ignore them. */
export const AUTOFIT_HYSTERESIS_PX = 4;
/** A settled auto-fit height reaches the server this long after the last change. */
export const AUTOFIT_SYNC_MS = 500;
/** Content taller than the card by more than this shows the overflow fade. */
const OVERFLOW_SLACK_PX = 8;

export const snapHeight = (h: number): number => Math.ceil(h / 4) * 4;

export const clampAutoHeight = (kind: CardKind, h: number): number => {
  const { minH, maxH } = CARD_SIZE_POLICY[kind];
  return Math.min(maxH, Math.max(minH, snapHeight(h)));
};

/** Card kinds whose height can follow their content. */
const AUTO_FIT_KINDS: ReadonlySet<CardKind> = new Set<CardKind>(["md", "diff", "html", "x-post", "code", "terminal", "json", "trace"]);
export const isAutoFitKind = (kind: CardKind): boolean => AUTO_FIT_KINDS.has(kind);

/** Absent `heightMode` is `fixed`, so boards written before auto-fit never reflow. */
export const isAutoHeight = (card: Pick<Card, "kind" | "frame">): boolean => card.frame.heightMode === "auto" && isAutoFitKind(card.kind);

/** The auto-fit height for a measured content height, or null when the card is fixed or already close enough. */
export function autoFitTarget(card: Pick<Card, "kind" | "frame">, measuredH: number): number | null {
  if (!isAutoHeight(card) || measuredH <= 0) return null;
  const target = clampAutoHeight(card.kind, measuredH);
  return Math.abs(target - card.frame.h) < AUTOFIT_HYSTERESIS_PX ? null : target;
}

/** Content runs past the card's bottom edge (an `auto` card at its ceiling, or a `fixed` one sized by hand). */
export const isOverflowing = (frameH: number, measuredH: number | undefined): boolean =>
  measuredH !== undefined && measuredH > frameH + OVERFLOW_SLACK_PX;

/** Resize handles that move a card's top or bottom edge. */
const VERTICAL_HANDLES: ReadonlySet<RigHandle> = new Set(["n", "s", "nw", "ne", "sw", "se"]);

/**
 * After a rig resize: a handle that moved the top or bottom edge is a manual height, so every card whose
 * height changed locks to `fixed`; pure `e` / `w` drags keep `auto` so content reflows to the new width.
 */
export function lockResizedHeights(base: Board, next: Board, handle: RigHandle): Board {
  if (!VERTICAL_HANDLES.has(handle)) return next;
  const before = new Map(base.cards.map((c) => [c.id, c.frame.h]));
  let changed = false;
  const cards = next.cards.map((c) => {
    const h = before.get(c.id);
    if (h === undefined || h === c.frame.h || c.frame.heightMode === "fixed") return c;
    changed = true;
    return { ...c, frame: { ...c.frame, heightMode: "fixed" as HeightMode } };
  });
  return changed ? { ...next, cards } : next;
}

/** Double-click on the `s` / `n` handle: back to `auto`, snapped to the last measured content height when known. */
export function fitToContent(card: Card, measuredH: number | undefined): Card {
  const h = measuredH === undefined ? card.frame.h : clampAutoHeight(card.kind, measuredH);
  return { ...card, frame: { ...card.frame, h, heightMode: "auto" } };
}
