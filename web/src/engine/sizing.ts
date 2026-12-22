import { AUTOFIT_HYSTERESIS_PX, CARD_SIZE_POLICY, clampAutoHeight } from "../../../src/domain/card-sizing";
import type { Board, Card } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import type { CardKind, HeightMode } from "../../../src/domain/board-values";
import { rotatedShapeBounds } from "./inkShapeBounds";
import type { RigHandle } from "./rigHandles";
import { primitiveBounds } from "./noteTargetBounds";

export const AUTOFIT_SYNC_MS = 500;
export const CARD_CHROME_PX = 34;
const OVERFLOW_SLACK_PX = 8;
const GROWTH_GAP_PX = 8;
const SERVER_HEIGHT_SNAP_PX = 4;

const AUTO_FIT_KINDS: ReadonlySet<CardKind> = new Set<CardKind>(["md", "diff", "html", "x-post", "code", "terminal", "json", "trace"]);
export const isAutoFitKind = (kind: CardKind): boolean => AUTO_FIT_KINDS.has(kind);

export const isAutoHeight = (card: Pick<Card, "kind" | "frame">): boolean => card.frame.heightMode === "auto" && isAutoFitKind(card.kind);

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

function fitHeight({ kind, frame }: Pick<Card, "kind" | "frame">, measuredH: number, board?: Board): number {
  let target = clampAutoHeight(kind, measuredH);
  if (!board || target <= frame.h) return target;
  for (const next of growthObstacles(board)) {
    if (next.y < frame.y + frame.h || next.x >= frame.x + frame.w || next.x + next.w <= frame.x) continue;
    const room = Math.floor((next.y - frame.y - CARD_CHROME_PX - GROWTH_GAP_PX) / SERVER_HEIGHT_SNAP_PX) * SERVER_HEIGHT_SNAP_PX;
    if (room < CARD_SIZE_POLICY[kind].minH) return frame.h;
    target = Math.min(target, Math.max(frame.h, room));
  }
  return target;
}

export function autoFitTarget(card: Pick<Card, "kind" | "frame">, measuredH: number, board?: Board): number | null {
  if (!isAutoHeight(card) || measuredH <= 0) return null;
  const target = fitHeight(card, measuredH, board);
  return Math.abs(target - card.frame.h) < AUTOFIT_HYSTERESIS_PX ? null : target;
}

export const isOverflowing = (frameH: number, measuredH: number | undefined): boolean =>
  measuredH !== undefined && measuredH > frameH + OVERFLOW_SLACK_PX;

const VERTICAL_HANDLES: ReadonlySet<RigHandle> = new Set(["n", "s", "nw", "ne", "sw", "se"]);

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

export function fitToContent(card: Card, measuredH: number | undefined, board?: Board): Card {
  const h = measuredH === undefined ? card.frame.h : fitHeight(card, measuredH, board);
  return { ...card, frame: { ...card.frame, h, heightMode: "auto" } };
}
