import { shapeBounds } from "./interaction";
import type { Bounds, Card, Edge, InkShape, Mark } from "../types";

/** How long a card shimmers after an agent writes, creates, or reverts it over SSE. */
export const AGENT_WRITE_GLOW_MS = 3200;

export type AgentCardState = "working" | "updated";

const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;

/** Card ids a shape points to or sits on: explicit `cardId`, bound arrow endpoints, or overlapping card frames. */
function shapeCardIds(shape: InkShape, cards: readonly Card[], byShape: ReadonlyMap<string, InkShape>): string[] {
  const ids = new Set<string>();
  if (shape.cardId) ids.add(shape.cardId);
  if (shape.kind !== "stroke" && shape.kind !== "text") {
    for (const binding of [shape.startBinding, shape.endBinding]) {
      if (!binding) continue;
      if (binding.targetKind === "card") ids.add(binding.targetId);
      else if (binding.targetKind === "shape") {
        const host = byShape.get(binding.targetId);
        if (host?.cardId) ids.add(host.cardId);
        else if (host) {
          const box = shapeBounds(host);
          for (const card of cards) if (overlaps(box, card.frame)) ids.add(card.id);
        }
      }
    }
  }
  if (ids.size === 0) {
    const box = shapeBounds(shape);
    for (const card of cards) if (overlaps(box, card.frame)) ids.add(card.id);
  }
  return [...ids];
}

function workingCardIds(
  cards: readonly Card[],
  marks: readonly Mark[],
  ink: readonly InkShape[],
  edges: readonly Edge[],
): ReadonlySet<string> {
  const byShape = new Map(ink.map((s) => [s.id, s]));
  const byEdge = new Map(edges.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const mark of marks) {
    if (mark.status !== "working") continue;
    if (mark.cardId !== null) {
      out.add(mark.cardId);
      continue;
    }
    const ref = mark.targetRef;
    if (!ref) continue;
    if (ref.kind === "card") out.add(ref.id);
    else if (ref.kind === "shape") {
      const shape = byShape.get(ref.id);
      if (shape) for (const id of shapeCardIds(shape, cards, byShape)) out.add(id);
    } else if (ref.kind === "edge") {
      const edge = byEdge.get(ref.id);
      if (edge) {
        out.add(edge.from);
        out.add(edge.to);
      }
    }
  }
  return out;
}

/**
 * Per-card live agent status: `"working"` while a mark on (or pointing to) the card is acked `"working"`
 * or an X post is hydrating; `"updated"` during the post-write shimmer window after an agent SSE write.
 */
export function agentCardStates(
  cards: readonly Card[],
  marks: readonly Mark[],
  recentWrites: ReadonlySet<string>,
  ink: readonly InkShape[] = [],
  edges: readonly Edge[] = [],
): ReadonlyMap<string, AgentCardState> {
  const working = workingCardIds(cards, marks, ink, edges);
  const states = new Map<string, AgentCardState>();
  for (const card of cards) {
    if (working.has(card.id) || card.x?.pending === true) states.set(card.id, "working");
    else if (recentWrites.has(card.id)) states.set(card.id, "updated");
  }
  return states;
}

/**
 * Cards an agent is busy with right now: an open mark on (or targeting) the card acked "working", an X post
 * still hydrating, or an agent write in the last {@link AGENT_WRITE_GLOW_MS}.
 */
export function agentWorkingIds(
  cards: readonly Card[],
  marks: readonly Mark[],
  recentWrites: ReadonlySet<string>,
  ink: readonly InkShape[] = [],
  edges: readonly Edge[] = [],
): ReadonlySet<string> {
  return new Set(agentCardStates(cards, marks, recentWrites, ink, edges).keys());
}
