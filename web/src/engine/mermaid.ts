import type { InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";

export type NodeShape = "rect" | "round" | "diamond" | "ellipse";
export type Direction = "TD" | "LR" | "RL" | "BT";

export interface DiagramNode {
  readonly id: string;
  readonly label: string;
  readonly shape: NodeShape;
}

export interface DiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly arrow: boolean;
}

export interface DiagramGraph {
  readonly direction: Direction;
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
}

/** A `kind: "md"` card body whose single ```` ```mermaid ```` fence the sandbox renders with Pele. */
export const mermaidCardMarkdown = (source: string): string => `\`\`\`mermaid\n${source.trim()}\n\`\`\`\n`;

// ── Mermaid flowchart parsing ───────────────────────────────────────────────

const HEADER = /^\s*(?:graph|flowchart)(?:\s+(TD|TB|LR|RL|BT))?\s*$/i;
const IGNORED = /^\s*(?:%%|classDef\b|class\b|style\b|linkStyle\b|click\b|subgraph\b|end\b|direction\b)/i;
/** Hyphens are allowed inside ids only between word chars, so `A-->B` never swallows the link. */
const NODE_ID = /^\s*([A-Za-z0-9_](?:\w|-(?=\w))*)/;
/** Bracket pairs in match-priority order: doubled forms first so `((x))` never reads as `(x)`. */
const SHAPES: readonly (readonly [string, string, NodeShape])[] = [
  ["((", "))", "ellipse"],
  ["([", "])", "ellipse"],
  ["[[", "]]", "rect"],
  ["{{", "}}", "diamond"],
  ["[(", ")]", "rect"],
  ["[", "]", "rect"],
  ["{", "}", "diamond"],
  ["(", ")", "round"],
  [">", "]", "rect"],
];
const LINK =
  /^\s*(?:(?:--|==|-\.)\s+([^|>\n]+?)\s+(-{2,}>|={2,}>|\.->|-{3,}|={3,}|-\.-)|(-\.+->|-{2,}>|={2,}>|-\.+-|-{3,}|={3,}))\s*(?:\|([^|]*)\|)?/;

const cleanLabel = (raw: string): string =>
  raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/^["'`]|["'`]$/g, "")
    .trim();

interface NodeRef {
  readonly node: DiagramNode;
  readonly explicit: boolean;
  readonly rest: string;
}

function readNode(src: string): NodeRef | null {
  const idMatch = NODE_ID.exec(src);
  if (!idMatch?.[1]) return null;
  const id = idMatch[1];
  const after = src.slice(idMatch[0].length);
  for (const [open, close, shape] of SHAPES) {
    if (!after.startsWith(open)) continue;
    const end = after.indexOf(close, open.length);
    if (end < 0) continue;
    const label = cleanLabel(after.slice(open.length, end)) || id;
    return { node: { id, label, shape }, explicit: true, rest: after.slice(end + close.length) };
  }
  return { node: { id, label: id, shape: "rect" }, explicit: false, rest: after };
}

interface Builder {
  readonly nodes: Map<string, DiagramNode>;
  readonly edges: DiagramEdge[];
}

function addNode(b: Builder, ref: NodeRef): void {
  if (ref.explicit || !b.nodes.has(ref.node.id)) b.nodes.set(ref.node.id, ref.node);
}

/** One statement: `A[x] --> B{y} -->|no| C`. Unparseable tails are dropped, never thrown. */
function parseStatement(b: Builder, statement: string): boolean {
  let ref = readNode(statement);
  if (!ref) return false;
  addNode(b, ref);
  for (;;) {
    const link = LINK.exec(ref.rest);
    if (!link) return ref.rest.trim() === "";
    const next = readNode(ref.rest.slice(link[0].length));
    if (!next) return false;
    addNode(b, next);
    const token = link[2] ?? link[3] ?? "";
    const label = cleanLabel(link[1] ?? link[4] ?? "");
    b.edges.push({ from: ref.node.id, to: next.node.id, arrow: token.endsWith(">"), ...(label ? { label } : {}) });
    ref = next;
  }
}

const normalizeDirection = (raw: string | undefined): Direction => {
  const d = (raw ?? "TD").toUpperCase();
  return d === "TB" ? "TD" : (d as Direction);
};

/** Pure local parser for Mermaid `graph` / `flowchart` (TD/TB/LR/RL/BT). Null when the source is not a flowchart. */
export function parseMermaid(src: string, strict = false): DiagramGraph | null {
  const statements = src.split(/\r?\n|;/).filter((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  const header = HEADER.exec(statements[0] ?? "");
  if (!header) return null;
  const b: Builder = { nodes: new Map(), edges: [] };
  for (const statement of statements.slice(1)) {
    if (IGNORED.test(statement)) {
      if (strict) return null;
    } else if (!parseStatement(b, statement) && strict) return null;
  }
  if (b.nodes.size === 0 || (strict && b.edges.some((edge) => edge.from === edge.to))) return null;
  return { direction: normalizeDirection(header[1]), nodes: [...b.nodes.values()], edges: b.edges };
}

// ── `A -> B -> C` shorthand ─────────────────────────────────────────────────

const SHORTHAND_ARROW = /\s*(?:-+>|=+>|→)\s*/;

const slug = (label: string): string => label.toLowerCase().replace(/\s+/g, " ").trim();

/** Arrow-chain shorthand, one chain per line. Labels ending in `?` become decision diamonds. */
export function parseArrowShorthand(src: string): DiagramGraph | null {
  const chains = src
    .split(/\r?\n/)
    .map((l) => l.split(SHORTHAND_ARROW).map((p) => p.trim()))
    .filter((parts) => parts.length > 1 && parts.every((p) => p.length > 0));
  if (chains.length === 0) return null;
  const nodes = new Map<string, DiagramNode>();
  const edges: DiagramEdge[] = [];
  for (const parts of chains) {
    parts.forEach((label, i) => {
      const id = slug(label);
      if (!nodes.has(id)) nodes.set(id, { id, label, shape: label.endsWith("?") ? "diamond" : "rect" });
      const prev = parts[i - 1];
      if (prev !== undefined) edges.push({ from: slug(prev), to: id, arrow: true });
    });
  }
  return { direction: "LR", nodes: [...nodes.values()], edges };
}

/** Mermaid first, then arrow shorthand. */
export function parseDiagram(src: string): DiagramGraph | null {
  return parseMermaid(src) ?? parseArrowShorthand(src);
}

// ── layered layout ──────────────────────────────────────────────────────────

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

const CHAR_W = 0.5;
export const DIAGRAM_TEXT = 18;
const LAYER_GAP = 72;
const NODE_GAP = 40;

function nodeSize(node: DiagramNode): { w: number; h: number } {
  const text = node.label.length * DIAGRAM_TEXT * CHAR_W;
  if (node.shape === "diamond") return { w: Math.max(132, text * 1.6 + 32), h: 88 };
  if (node.shape === "ellipse") return { w: Math.max(120, text * 1.3 + 32), h: 64 };
  return { w: Math.max(112, text + 40), h: 56 };
}

/** Back edges found by DFS are ignored for ranking so cycles still lay out. */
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

/** Longest-path layer per node over the acyclic forward edges. */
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

/** Layered top-down (TD/BT) or left-to-right (LR/RL) layout centered on (0, 0). */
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

// ── ink conversion ──────────────────────────────────────────────────────────

/** Distance from a node's center to its outline along direction (ux, uy). */
function boundaryReach(n: PlacedNode, ux: number, uy: number): number {
  const hw = n.w / 2;
  const hh = n.h / 2;
  const ax = Math.abs(ux) / hw;
  const ay = Math.abs(uy) / hh;
  if (n.shape === "diamond") return 1 / Math.max(1e-6, ax + ay);
  if (n.shape === "ellipse") return 1 / Math.max(1e-6, Math.hypot(ax, ay));
  return 1 / Math.max(1e-6, Math.max(ax, ay));
}

const center = (n: PlacedNode): Point => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

export interface InkFactory {
  readonly id: () => string;
  readonly seed: () => number;
}

const EDGE_GAP = 6;
const NODE_INK: Record<NodeShape, "rect" | "diamond" | "ellipse"> = { rect: "rect", round: "rect", diamond: "diamond", ellipse: "ellipse" };

function textShape(f: InkFactory, label: string, c: Point, size: number): InkShape {
  return { id: f.id(), seed: f.seed(), kind: "text", x: c.x - (label.length * size * CHAR_W) / 2, y: c.y + size * 0.35, text: label, size };
}

/**
 * Native rough ink for a parsed diagram, centered on `at` and scaled by `scale` (pass 1/zoom so it reads
 * the same size on screen). Nodes become rect/diamond/ellipse + label, edges become arrows clipped to outlines.
 */
export function diagramToInk(g: DiagramGraph, at: Point, f: InkFactory, scale = 1): InkShape[] {
  const layout = layoutDiagram(g);
  const nodes = layout.nodes.map((n) => ({ ...n, x: at.x + n.x * scale, y: at.y + n.y * scale, w: n.w * scale, h: n.h * scale }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const shapeIds = new Map<string, string>();
  const size = DIAGRAM_TEXT * scale;
  const shapes: InkShape[] = [];
  for (const n of nodes) {
    const id = f.id();
    const groupId = f.id();
    shapeIds.set(n.id, id);
    shapes.push({ id, groupId, seed: f.seed(), kind: NODE_INK[n.shape], x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h });
    shapes.push({ ...textShape(f, n.label, center(n), size), groupId });
  }
  for (const e of g.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || a === b) continue;
    const ca = center(a);
    const cb = center(b);
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
    const ux = (cb.x - ca.x) / len;
    const uy = (cb.y - ca.y) / len;
    const ra = boundaryReach(a, ux, uy) + EDGE_GAP * scale;
    const rb = boundaryReach(b, -ux, -uy) + EDGE_GAP * scale;
    const p1 = { x: ca.x + ux * ra, y: ca.y + uy * ra };
    const p2 = { x: cb.x - ux * rb, y: cb.y - uy * rb };
    const horizontal = Math.abs(ux) > Math.abs(uy);
    shapes.push({
      id: f.id(), seed: f.seed(), kind: e.arrow ? "arrow" : "line", x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
      ...(e.label ? { label: e.label } : {}),
      startBinding: { targetKind: "shape", targetId: shapeIds.get(a.id)!, anchor: horizontal ? (ux > 0 ? "e" : "w") : (uy > 0 ? "s" : "n") },
      endBinding: { targetKind: "shape", targetId: shapeIds.get(b.id)!, anchor: horizontal ? (ux > 0 ? "w" : "e") : (uy > 0 ? "n" : "s") },
    });
  }
  return shapes;
}
