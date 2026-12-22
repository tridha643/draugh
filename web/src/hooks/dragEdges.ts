import { edgePaths } from "../engine/edgePaths";
import type { DomJournal } from "../engine/gesture";
import type { Edge, Frame } from "../types";
import { queryEdgeGroupEl } from "./canvasElements";

export interface EdgeElements {
  readonly shaftEl: SVGPathElement | null;
  readonly arrowEl: SVGPathElement | null;
  readonly midEl: SVGCircleElement | null;
}

export interface DragEdgeBinding extends EdgeElements {
  readonly edge: Edge;
  readonly fromMoved: boolean;
  readonly toMoved: boolean;
  readonly fromBase: Frame;
  readonly toBase: Frame;
}

export function edgeElementsOf(groupEl: SVGGElement | null): EdgeElements {
  return {
    shaftEl: groupEl?.querySelector<SVGPathElement>("path[data-edge-shaft]") ?? null,
    arrowEl: groupEl?.querySelector<SVGPathElement>("path[data-edge-arrow]") ?? null,
    midEl: groupEl?.querySelector<SVGCircleElement>("circle[data-edge-mid]") ?? null,
  };
}

function bindMovedEdge(
  world: HTMLElement,
  edge: Edge,
  movingCardIds: ReadonlySet<string>,
  frameMap: ReadonlyMap<string, Frame>,
): DragEdgeBinding | null {
  const fromMoved = movingCardIds.has(edge.from);
  const toMoved = movingCardIds.has(edge.to);
  if (!fromMoved && !toMoved) return null;
  const fromBase = frameMap.get(edge.from);
  const toBase = frameMap.get(edge.to);
  if (!fromBase || !toBase) return null;
  const groupEl = queryEdgeGroupEl(world, edge.id);
  if (!groupEl) return null;
  return { edge, fromMoved, toMoved, fromBase, toBase, ...edgeElementsOf(groupEl) };
}

export function collectEdgeBindings(
  world: HTMLElement | null,
  edges: readonly Edge[],
  movingCardIds: ReadonlySet<string>,
  frameMap: ReadonlyMap<string, Frame>,
): DragEdgeBinding[] {
  if (!world || movingCardIds.size === 0) return [];
  return edges.flatMap((edge) => bindMovedEdge(world, edge, movingCardIds, frameMap) ?? []);
}

export function writeEdgePaths(
  journal: DomJournal,
  elements: EdgeElements,
  paths: ReturnType<typeof edgePaths>,
): void {
  if (elements.shaftEl) {
    journal.attr(elements.shaftEl, "d", paths.shaft);
    if (paths.dash !== undefined) journal.attr(elements.shaftEl, "stroke-dasharray", String(paths.dash));
  }
  if (elements.arrowEl) journal.attr(elements.arrowEl, "d", paths.head);
  if (elements.midEl) {
    journal.attr(elements.midEl, "cx", String(paths.mid.x));
    journal.attr(elements.midEl, "cy", String(paths.mid.y));
  }
}

export function flushEdgeBindingsDom(
  journal: DomJournal,
  bindings: readonly DragEdgeBinding[],
  zoom: number,
  resolveFrom: (binding: DragEdgeBinding) => Frame,
  resolveTo: (binding: DragEdgeBinding) => Frame,
): void {
  if (bindings.length === 0) return;
  const headSize = 7 / zoom;
  for (const binding of bindings) {
    writeEdgePaths(
      journal,
      binding,
      edgePaths(resolveFrom(binding), resolveTo(binding), binding.edge, headSize),
    );
  }
}
