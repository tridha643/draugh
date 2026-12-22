import type { CardId } from "../../domain/board-ids.ts";
import { validateTreeEdgeAdditions, type Edge } from "../../domain/card-edges.ts";
import { BadRequestError } from "../../ports/errors.ts";
import { Refusal, type Mutation } from "./history.ts";
import { readEdgeRows, replaceIncomingEdgeRows } from "./edge-rows.ts";
import { detachMarkTargets } from "./mark-rows.ts";

export const checkTree = (base: ReadonlyArray<Edge>, added: ReadonlyArray<Pick<Edge, "from" | "to">>) => {
  const violation = validateTreeEdgeAdditions(base, added);
  return violation && new Refusal(new BadRequestError({ message: violation.message, issues: [violation.issue] }));
};

const checkIncoming = (edges: ReadonlyArray<Edge>, id: CardId, next: ReadonlyArray<Edge>) =>
  checkTree(
    edges.filter((e) => e.to !== id),
    next,
  );

export const prepareIncomingEdges = async (m: Mutation, id: CardId, edges: ReadonlyArray<Edge> | undefined) => {
  if (edges === undefined) return async () => ({});
  const existing = await readEdgeRows(m.tx, m.key);
  const broken = checkIncoming(
    existing.map((r) => r.edge),
    id,
    edges,
  );
  if (broken) return broken;
  return async () => {
    const removed = await replaceIncomingEdgeRows(m.tx, m.key, id, existing, edges);
    return { replaceIncoming: { id, edges }, ...(await detachMarkTargets(m.tx, m.key, m.seq, removed)) };
  };
};
