import { validateTreeEdgeAdditions } from "../../domain/card-edges.ts";

type EdgeList = Parameters<typeof validateTreeEdgeAdditions>[0];

export const edgeProblem = (existing: EdgeList, added: EdgeList): string | null =>
  validateTreeEdgeAdditions(existing, added)?.message ?? null;
