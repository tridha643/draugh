import type { InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import { boundsCenter } from "./planeGeometry";
import type { NodeShape, DiagramEdge, DiagramGraph } from "./mermaid";
import { type PlacedNode, CHAR_W, DIAGRAM_TEXT, layoutDiagram } from "./diagramLayout";

function boundaryReach(n: PlacedNode, ux: number, uy: number): number {
  const hw = n.w / 2;
  const hh = n.h / 2;
  const ax = Math.abs(ux) / hw;
  const ay = Math.abs(uy) / hh;
  if (n.shape === "diamond") return 1 / Math.max(1e-6, ax + ay);
  if (n.shape === "ellipse") return 1 / Math.max(1e-6, Math.hypot(ax, ay));
  return 1 / Math.max(1e-6, Math.max(ax, ay));
}

export interface InkFactory {
  readonly id: () => string;
  readonly seed: () => number;
}

const EDGE_GAP = 6;
const NODE_INK: Record<NodeShape, "rect" | "diamond" | "ellipse"> = { rect: "rect", round: "rect", diamond: "diamond", ellipse: "ellipse" };

function textShape(f: InkFactory, label: string, c: Point, size: number): InkShape {
  return { id: f.id(), seed: f.seed(), kind: "text", x: c.x - (label.length * size * CHAR_W) / 2, y: c.y + size * 0.35, text: label, size };
}

type Port = "n" | "e" | "s" | "w";

const OPPOSITE_PORT: Record<Port, Port> = { n: "s", e: "w", s: "n", w: "e" };

function facingPort(ux: number, uy: number): Port {
  if (Math.abs(ux) > Math.abs(uy)) return ux > 0 ? "e" : "w";
  return uy > 0 ? "s" : "n";
}

function edgeInk(e: DiagramEdge, a: PlacedNode, b: PlacedNode, shapeIds: ReadonlyMap<string, string>, f: InkFactory, scale: number): InkShape {
  const ca = boundsCenter(a);
  const cb = boundsCenter(b);
  const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
  const ux = (cb.x - ca.x) / len;
  const uy = (cb.y - ca.y) / len;
  const ra = boundaryReach(a, ux, uy) + EDGE_GAP * scale;
  const rb = boundaryReach(b, -ux, -uy) + EDGE_GAP * scale;
  const port = facingPort(ux, uy);
  return {
    id: f.id(), seed: f.seed(), kind: e.arrow ? "arrow" : "line",
    x1: ca.x + ux * ra, y1: ca.y + uy * ra, x2: cb.x - ux * rb, y2: cb.y - uy * rb,
    ...(e.label ? { label: e.label } : {}),
    startBinding: { targetKind: "shape", targetId: shapeIds.get(a.id)!, anchor: port },
    endBinding: { targetKind: "shape", targetId: shapeIds.get(b.id)!, anchor: OPPOSITE_PORT[port] },
  };
}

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
    shapes.push({ ...textShape(f, n.label, boundsCenter(n), size), groupId });
  }
  for (const e of g.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (a && b && a !== b) shapes.push(edgeInk(e, a, b, shapeIds, f, scale));
  }
  return shapes;
}
