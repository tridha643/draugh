import type { AgentPrimitive, Bounds, Card, CanvasFrame, InkShape, MarkTargetRef, Point } from "../types";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import { edgeAt } from "./bindings";
import { cardAt, containsPoint, frameEdgeAt, hitTestShape } from "./interaction";
import type { TargetBoard } from "./notes";
import { shapeBounds } from "./rigging";

const CLOSED_KINDS: ReadonlySet<InkShape["kind"]> = new Set(["rect", "diamond", "ellipse", "text"]);

/** Topmost shape whose stroke (or fill) passes within `tolerance` of `p`. */
const shapeOnStroke = (ink: readonly InkShape[], p: Point, tolerance: number): InkShape | undefined =>
  ink.findLast((sh) => hitTestShape(sh, p, tolerance));

/** Topmost closed shape (box, diamond, ellipse, text) whose bounds hold `p`, even when it is unfilled. */
const shapeAround = (ink: readonly InkShape[], p: Point): InkShape | undefined =>
  ink.findLast((sh) => CLOSED_KINDS.has(sh.kind) && containsPoint(shapeBounds(sh), p));

/** `outer` holds all of `inner`. */
const encloses = (outer: Bounds, inner: Bounds): boolean =>
  containsPoint(outer, inner) && containsPoint(outer, { x: inner.x + inner.w, y: inner.y + inner.h });

const grown = (b: Bounds, pad: number): Bounds => ({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });

/** The card under `p`, else the frontmost card within `pad` of it. */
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

/** A frame catches a press on its outline or title, or anywhere inside it while it groups nothing. */
function frameAt(frames: readonly CanvasFrame[], board: Pick<TargetBoard, "cards" | "ink">, p: Point, tolerance: number): string | null {
  const edge = frameEdgeAt(frames, p, tolerance);
  if (edge !== null) return edge;
  const empty = (f: CanvasFrame): boolean => !board.cards.some((c) => encloses(f, c.frame)) && !board.ink.some((sh) => encloses(f, shapeBounds(sh)));
  return frames.findLast((f) => containsPoint(f, p) && empty(f))?.id ?? null;
}

/**
 * The object a Note-tool press at `p` pins its note to, or `null` for a free-floating note on the floor. Priority:
 * an ink shape's stroke, a card, the inside of a closed ink shape, a card within `tolerance`, a card-to-card edge,
 * an agent primitive, then a canvas frame. `board.ink` should hold only the ink that is drawn.
 */
export function noteTargetAt(board: TargetBoard, p: Point, tolerance: number): MarkTargetRef | null {
  const arrow = board.ink.findLast((sh) => sh.kind === "arrow" && hitTestShape(sh, p, tolerance));
  if (arrow) return { kind: "shape", id: arrow.id };
  const stroke = shapeOnStroke(board.ink, p, tolerance / 2);
  if (stroke) return { kind: "shape", id: stroke.id };
  const card = cardAt(board.cards, p);
  if (card) return { kind: "card", id: card.id };
  const inside = shapeAround(board.ink, p);
  if (inside) return { kind: "shape", id: inside.id };
  const near = cardNear(board.cards, p, tolerance);
  if (near) return { kind: "card", id: near.id };
  const edge = edgeAt(new Map(board.cards.map((c) => [c.id, c.frame])), board.edges, p, tolerance);
  if (edge) return { kind: "edge", id: edge };
  const primitive = (board.primitives ?? []).findLast((pr) => primitiveHit(pr, p, tolerance));
  if (primitive) return { kind: "primitive", id: primitive.id };
  const frame = frameAt(board.frames, board, p, tolerance);
  return frame === null ? null : { kind: "frame", id: frame };
}
