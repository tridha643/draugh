import type { AgentPrimitive, Card, CanvasFrame, InkShape, MarkTargetRef } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import { edgeAt } from "./edgeGeometry";
import { cardAt } from "./cardMoves";
import { containsPoint } from "./planeGeometry";
import { frameEdgeAt } from "./canvasFrames";
import { hitTestShape } from "./inkHitTest";
import type { TargetBoard } from "./noteTargetBounds";
import { isClosedShape } from "./rigShapes";
import { inkShapeBounds } from "./inkShapeBounds";

const shapeOnStroke = (ink: readonly InkShape[], p: Point, tolerance: number): InkShape | undefined =>
  ink.findLast((sh) => hitTestShape(sh, p, tolerance));

const shapeAround = (ink: readonly InkShape[], p: Point, card?: Card | null): InkShape | undefined =>
  ink.findLast((sh) => {
    if (card && sh.cardId !== card.id) return false;
    if (sh.kind === "text") return containsPoint(inkShapeBounds(sh), p);
    return isClosedShape(sh) && hitTestShape({ ...sh, fillStyle: "solid" }, p, 0);
  });

const encloses = (outer: Bounds, inner: Bounds): boolean =>
  containsPoint(outer, inner) && containsPoint(outer, { x: inner.x + inner.w, y: inner.y + inner.h });

const grown = (b: Bounds, pad: number): Bounds => ({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });

export function cardNear(cards: readonly Card[], p: Point, pad: number): Card | null {
  const hit = cardAt(cards, p);
  if (hit) return hit;
  let best: Card | null = null;
  for (const c of cards) {
    if (containsPoint(grown(c.frame, pad), p) && (best === null || c.order > best.order)) best = c;
  }
  return best;
}

function primitiveHit(p: AgentPrimitive, at: Point, tolerance: number): boolean {
  const frame = primitiveFrames([p])[0];
  if (frame) return frameEdgeAt([frame], at, tolerance) !== null || containsPoint(frame, at);
  const ink = primitiveToInk(p);
  return ink !== null && (hitTestShape(ink, at, tolerance) || shapeAround([ink], at) !== undefined);
}

function frameAt(frames: readonly CanvasFrame[], board: Pick<TargetBoard, "cards" | "ink">, p: Point, tolerance: number): string | null {
  const edge = frameEdgeAt(frames, p, tolerance);
  if (edge !== null) return edge;
  const empty = (f: CanvasFrame): boolean => !board.cards.some((c) => encloses(f, c.frame)) && !board.ink.some((sh) => encloses(f, inkShapeBounds(sh)));
  return frames.findLast((f) => containsPoint(f, p) && empty(f))?.id ?? null;
}

export function noteTargetAt(board: TargetBoard, p: Point, tolerance: number): MarkTargetRef | null {
  const arrow = board.ink.findLast((sh) => sh.kind === "arrow" && hitTestShape(sh, p, tolerance));
  if (arrow) return { kind: "shape", id: arrow.id };
  const stroke = shapeOnStroke(board.ink, p, tolerance / 2);
  if (stroke) return { kind: "shape", id: stroke.id };
  const card = cardAt(board.cards, p);
  const inside = shapeAround(board.ink, p, card);
  if (inside) return { kind: "shape", id: inside.id };
  const near = card ?? cardNear(board.cards, p, tolerance);
  if (near) return { kind: "card", id: near.id };
  const edge = edgeAt(new Map(board.cards.map((c) => [c.id, c.frame])), board.edges, p, tolerance);
  if (edge) return { kind: "edge", id: edge };
  const primitive = (board.primitives ?? []).findLast((pr) => primitiveHit(pr, p, tolerance));
  if (primitive) return { kind: "primitive", id: primitive.id };
  const frame = frameAt(board.frames, board, p, tolerance);
  return frame === null ? null : { kind: "frame", id: frame };
}
