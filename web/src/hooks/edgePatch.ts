import type { Board, Edge } from "../types";

export function patchEdge(
  board: Board,
  edgeIdToPatch: string,
  patch: Partial<Pick<Edge, "style" | "routing" | "color" | "bend">>,
): Board | null {
  const edge = board.edges.find((candidate) => candidate.id === edgeIdToPatch);
  if (!edge) return null;
  const next = Object.fromEntries(
    Object.entries({ ...edge, ...patch }).filter(([, value]) => value !== undefined),
  ) as unknown as Edge;
  if (JSON.stringify(next) === JSON.stringify(edge)) return null;
  return {
    ...board,
    edges: board.edges.map((candidate) => (candidate.id === edgeIdToPatch ? next : candidate)),
  };
}
