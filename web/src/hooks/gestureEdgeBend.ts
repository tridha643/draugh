import { edgeBendAt } from "../engine/edgeGeometry";
import { edgePaths } from "../engine/edgePaths";
import type { Point } from "../../../src/domain/geo";
import { queryEdgeGroupEl } from "./canvasElements";
import { edgeElementsOf, writeEdgePaths } from "./dragEdges";
import { patchEdge } from "./edgePatch";
import type { Gesture, GestureContext } from "./gestureTypes";

function straightenEdge(ctx: GestureContext, id: string): void {
  const next = patchEdge(ctx.state.present(), id, { bend: undefined });
  if (next) ctx.selection.commitEdge(next, id);
}

export function startEdgeBend(ctx: GestureContext, id: string): void {
  if (ctx.isDoubleTap(`edge-mid:${id}`)) {
    straightenEdge(ctx, id);
    return;
  }
  const base = ctx.state.present();
  const edge = base.edges.find((candidate) => candidate.id === id);
  const from = edge && ctx.frames.get(edge.from);
  const to = edge && ctx.frames.get(edge.to);
  if (!edge || !from || !to) return;
  ctx.beginGesture({
    kind: "edge-bend",
    id,
    edge,
    from,
    to,
    ...edgeElementsOf(queryEdgeGroupEl(ctx.worldEl, id)),
    patch: null,
  });
}

export function applyEdgeBend(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "edge-bend" }>,
  world: Point,
): void {
  const bend = edgeBendAt(gesture.from, gesture.to, world);
  const patch =
    gesture.edge.routing === "straight" ? { bend, routing: "curved" as const } : { bend };
  ctx.markDragging();
  gesture.patch = patch;
  const paths = edgePaths(
    gesture.from,
    gesture.to,
    { ...gesture.edge, ...patch },
    7 / ctx.camera.z,
  );
  writeEdgePaths(ctx.journal, gesture, paths);
}
