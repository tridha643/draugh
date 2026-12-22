import type { DiagramNode, DiagramEdge, DiagramGraph } from "./mermaid";

export interface PlacedNode extends DiagramNode {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Layout {
  readonly nodes: readonly PlacedNode[];
  readonly width: number;
  readonly height: number;
}

export const CHAR_W = 0.5;
export const DIAGRAM_TEXT = 18;
const LAYER_GAP = 72;
const NODE_GAP = 40;

function nodeSize(node: DiagramNode): { w: number; h: number } {
  const text = node.label.length * DIAGRAM_TEXT * CHAR_W;
  if (node.shape === "diamond") return { w: Math.max(132, text * 1.6 + 32), h: 88 };
  if (node.shape === "ellipse") return { w: Math.max(120, text * 1.3 + 32), h: 64 };
  return { w: Math.max(112, text + 40), h: 56 };
}

function forwardEdges(g: DiagramGraph): DiagramEdge[] {
  const out = new Map<string, DiagramEdge[]>();
  for (const e of g.edges) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const state = new Map<string, "open" | "done">();
  const keep: DiagramEdge[] = [];
  const visit = (id: string): void => {
    state.set(id, "open");
    for (const e of out.get(id) ?? []) {
      const s = state.get(e.to);
      if (s === "open") continue;
      keep.push(e);
      if (s === undefined) visit(e.to);
    }
    state.set(id, "done");
  };
  for (const n of g.nodes) if (!state.has(n.id)) visit(n.id);
  return keep.filter((e) => e.from !== e.to);
}

export function rankNodes(g: DiagramGraph): Map<string, number> {
  const edges = forwardEdges(g);
  const rank = new Map(g.nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < g.nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const next = (rank.get(e.from) ?? 0) + 1;
      if (next > (rank.get(e.to) ?? 0)) {
        rank.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return rank;
}

function orderLayers(g: DiagramGraph, rank: Map<string, number>): DiagramNode[][] {
  const layers: DiagramNode[][] = [];
  for (const n of g.nodes) (layers[rank.get(n.id) ?? 0] ??= []).push(n);
  const position = new Map<string, number>();
  layers.forEach((layer, li) => {
    if (li > 0) {
      const bary = (n: DiagramNode): number => {
        const preds = g.edges.filter((e) => e.to === n.id && position.has(e.from)).map((e) => position.get(e.from) ?? 0);
        return preds.length ? preds.reduce((a, b) => a + b, 0) / preds.length : Infinity;
      };
      layer.sort((a, b) => bary(a) - bary(b));
    }
    layer.forEach((n, i) => position.set(n.id, i));
  });
  return layers.filter((l) => l.length > 0);
}

export function layoutDiagram(g: DiagramGraph): Layout {
  const layers = orderLayers(g, rankNodes(g));
  const horizontal = g.direction === "LR" || g.direction === "RL";
  const sized = layers.map((layer) => layer.map((n) => ({ ...n, ...nodeSize(n) })));
  const depthOf = (n: { w: number; h: number }): number => (horizontal ? n.w : n.h);
  const breadthOf = (n: { w: number; h: number }): number => (horizontal ? n.h : n.w);
  const layerDepth = sized.map((l) => Math.max(...l.map(depthOf)));
  const layerBreadth = sized.map((l) => l.reduce((s, n) => s + breadthOf(n), 0) + NODE_GAP * (l.length - 1));
  const totalDepth = layerDepth.reduce((a, b) => a + b, 0) + LAYER_GAP * (layers.length - 1);
  const maxBreadth = Math.max(...layerBreadth);
  const flip = g.direction === "RL" || g.direction === "BT";
  const placed: PlacedNode[] = [];
  let depthCursor = -totalDepth / 2;
  sized.forEach((layer, li) => {
    const depth = layerDepth[li] ?? 0;
    let breadthCursor = -(layerBreadth[li] ?? 0) / 2;
    for (const n of layer) {
      const c = depthCursor + depth / 2;
      const along = flip ? -c : c;
      const across = breadthCursor + breadthOf(n) / 2;
      const cx = horizontal ? along : across;
      const cy = horizontal ? across : along;
      placed.push({ ...n, x: cx - n.w / 2, y: cy - n.h / 2 });
      breadthCursor += breadthOf(n) + NODE_GAP;
    }
    depthCursor += depth + LAYER_GAP;
  });
  return { nodes: placed, width: horizontal ? totalDepth : maxBreadth, height: horizontal ? maxBreadth : totalDepth };
}
