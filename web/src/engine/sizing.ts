import { AUTOFIT_HYSTERESIS_PX, CARD_SIZE_POLICY, clampAutoHeight } from "../../../src/domain/card-sizing";
import type { Board, Card } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import type { CardKind, HeightMode } from "../../../src/domain/board-values";
import { rotatedShapeBounds, type RigHandle } from "./riggingGeometry";
import { primitiveBounds } from "./notes";

/** A settled auto-fit height reaches the server this long after the last change. */
export const AUTOFIT_SYNC_MS = 500;
/** World height of a card's title row and tools (24px tools over a 10px gap). */
export const CARD_CHROME_PX = 34;
/** Content taller than the card by more than this shows the overflow fade. */
const OVERFLOW_SLACK_PX = 8;

/** Card kinds whose height can follow their content. */
const AUTO_FIT_KINDS: ReadonlySet<CardKind> = new Set<CardKind>(["md", "diff", "html", "x-post", "code", "terminal", "json", "trace"]);
export const isAutoFitKind = (kind: CardKind): boolean => AUTO_FIT_KINDS.has(kind);

/** Absent `heightMode` is `fixed`, so boards written before auto-fit never reflow. */
export const isAutoHeight = (card: Pick<Card, "kind" | "frame">): boolean => card.frame.heightMode === "auto" && isAutoFitKind(card.kind);

/** A bound connector moves with its endpoint. Counting it as a blocker would pin the card in place. */
function* growthObstacles(board: Board): Iterable<Bounds> {
  for (const card of board.cards) yield card.frame;
  yield* board.frames;
  for (const shape of board.ink) {
    if (shape.cardId || shape.sectionAnchor) continue;
    if ((shape.kind === "arrow" || shape.kind === "line") && (shape.startBinding || shape.endBinding)) continue;
    yield rotatedShapeBounds(shape);
  }
  for (const primitive of board.primitives ?? []) yield primitiveBounds(primitive);
}

/** Leave the next card's title and tools clear. Only constrain new growth so hand-placed overlaps stay put. */
function fitHeight({ kind, frame }: Pick<Card, "kind" | "frame">, measuredH: number, board?: Board): number {
  let target = clampAutoHeight(kind, measuredH);
  if (!board || target <= frame.h) return target;
  for (const next of growthObstacles(board)) {
    if (next.y < frame.y + frame.h || next.x >= frame.x + frame.w || next.x + next.w <= frame.x) continue;
    // Round down so the server's 4px snap cannot grow the card into the reserved space.
    const room = Math.floor((next.y - frame.y - CARD_CHROME_PX - 8) / 4) * 4;
    if (room < CARD_SIZE_POLICY[kind].minH) return frame.h;
    target = Math.min(target, Math.max(frame.h, room));
  }
  return target;
}

/** The auto-fit height for a measured content height, or null when the card is fixed or already close enough. */
export function autoFitTarget(card: Pick<Card, "kind" | "frame">, measuredH: number, board?: Board): number | null {
  if (!isAutoHeight(card) || measuredH <= 0) return null;
  const target = fitHeight(card, measuredH, board);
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
export function fitToContent(card: Card, measuredH: number | undefined, board?: Board): Card {
  const h = measuredH === undefined ? card.frame.h : fitHeight(card, measuredH, board);
  return { ...card, frame: { ...card.frame, h, heightMode: "auto" } };
}
