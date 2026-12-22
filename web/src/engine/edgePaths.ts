import rough from "roughjs";
import { pathDashes, pathLength, type PathDashes } from "./dashes";
import type { Options } from "roughjs/bin/core";
import type { RoughGenerator } from "roughjs/bin/generator";
import type { Edge, Frame } from "../types";
import type { Point } from "../../../src/domain/geo";
import { arrowHead } from "./linePath";
import { lineagePath, type EdgeLook, type EdgeGeometry, cubicAt, quadAt, straightEdge, elbowEdge, bentEdgeCore } from "./edgeGeometry";

export interface EdgeShaft {
  readonly shaft: string;
  readonly end: Point;
  readonly tangentFrom: Point;
  readonly mid: Point;
  readonly style: Edge["style"];
  readonly seed: number;
  readonly length: number;
}

export interface EdgeHead extends PathDashes {
  readonly head: string;
}

export interface EdgePaths extends PathDashes {
  readonly shaft: string;
  readonly head: string;
  readonly mid: Point;
}

let roughGenerator: RoughGenerator | null = null;
const roughGen = (): RoughGenerator => (roughGenerator ??= rough.generator());

export function edgeSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h >>> 1) || 1;
}

function roughD(g: RoughGenerator, drawables: readonly ReturnType<RoughGenerator["line"]>[]): string {
  return drawables.flatMap((dr) => dr.sets.map((set) => g.opsToPath(set, 2))).join(" ");
}

const CURVE_KNOTS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];

const SKETCHY_HEAD_SCALE = 1.6;

function sketchyOpts(seed: number): Options {
  return { seed, roughness: 1.1, bowing: 1.2, stroke: "currentColor" };
}

function sketchyShaft(knots: readonly Point[], curved: boolean, seed: number): string {
  const g = roughGen();
  const opts = sketchyOpts(seed);
  const pts = knots.map((p): [number, number] => [p.x, p.y]);
  return roughD(g, [curved ? g.curve(pts, opts) : g.linearPath(pts, opts)]);
}

function sketchyHead(end: Point, tangentFrom: Point, seed: number, chevron: number): string {
  const g = roughGen();
  const headSize = chevron * SKETCHY_HEAD_SCALE;
  const opts = sketchyOpts(seed);
  const angle = Math.atan2(end.y - tangentFrom.y, end.x - tangentFrom.x);
  const barbs = [-1, 1].map((sign) => {
    const a = angle + Math.PI - (sign * Math.PI) / 7;
    return g.line(end.x, end.y, end.x + Math.cos(a) * headSize, end.y + Math.sin(a) * headSize, opts);
  });
  return roughD(g, barbs);
}

function finishShaft(d: string, end: Point, tangentFrom: Point, mid: Point, style: Edge["style"], seed: number): EdgeShaft {
  const shaft = style === "none" ? "" : d;
  const length = style === "dashed" || style === "dotted" ? pathLength(shaft) : 0;
  return { shaft, end, tangentFrom, mid, style, seed, length };
}

function lineShaft(line: EdgeGeometry, style: Edge["style"], seed: number): EdgeShaft {
  const d = seed === 0 ? line.d : sketchyShaft(line.samples, false, seed);
  return finishShaft(d, line.end, line.tangentFrom, line.mid, style, seed);
}

export function edgeShaft(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook): EdgeShaft {
  const { routing, style, bend } = edge;
  const seed = style === "sketchy" ? edgeSeed(edge.id) : 0;
  if (routing === "straight") return lineShaft(straightEdge(from, to), style, seed);
  if (routing === "elbow") return lineShaft(elbowEdge(from, to, bend ?? { x: 0, y: 0 }), style, seed);
  if (bend) {
    const bent = bentEdgeCore(from, to, bend);
    const d = seed === 0 ? bent.d : sketchyShaft(CURVE_KNOTS.map((t) => quadAt(bent.start, bent.control, bent.end, t)), true, seed);
    return finishShaft(d, bent.end, bent.tangentFrom, bent.mid, style, seed);
  }
  const c = lineagePath(from, to);
  const d = seed === 0 ? c.d : sketchyShaft(CURVE_KNOTS.map((t) => cubicAt(c, t)), true, seed);
  return finishShaft(d, c.end, c.c2, cubicAt(c, 0.5), style, seed);
}

export function edgeHead(shaft: EdgeShaft, headSize: number): EdgeHead {
  if (shaft.style === "none") return { head: "" };
  const head =
    shaft.style === "sketchy"
      ? sketchyHead(shaft.end, shaft.tangentFrom, shaft.seed, headSize)
      : arrowHead(shaft.end, shaft.tangentFrom, headSize);
  return { head, ...pathDashes(shaft.style, shaft.length, (headSize * 1.5) / 7) };
}

const EDGE_PATH_CACHE_CAPACITY = 512;
const edgePathCache = new Map<string, EdgePaths>();
let edgeCacheHits = 0;
let edgeCacheMisses = 0;

export function edgePathCacheStatsForTests(): { readonly hits: number; readonly misses: number; readonly size: number } {
  return { hits: edgeCacheHits, misses: edgeCacheMisses, size: edgePathCache.size };
}

export function clearEdgePathCacheForTests(): void {
  edgePathCache.clear();
  edgeCacheHits = 0;
  edgeCacheMisses = 0;
}

function edgeCacheKey(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): string {
  const routing = edge.routing ?? "curved";
  const style = edge.style ?? "smooth";
  const bend = edge.bend ? `${edge.bend.x},${edge.bend.y}` : "";
  return `${style}|${style === "sketchy" ? edge.id : ""}|${routing}|${from.x},${from.y},${from.w},${from.h}|${to.x},${to.y},${to.w},${to.h}|${bend}|${Math.round(headSize * 1000)}`;
}

function computeEdgePaths(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): EdgePaths {
  const shaft = edgeShaft(from, to, edge);
  return { shaft: shaft.shaft, mid: shaft.mid, ...edgeHead(shaft, headSize) };
}

export function edgePaths(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): EdgePaths {
  const key = edgeCacheKey(from, to, edge, headSize);
  const cached = edgePathCache.get(key);
  if (cached !== undefined) {
    edgeCacheHits++;
    edgePathCache.delete(key);
    edgePathCache.set(key, cached);
    return cached;
  }
  edgeCacheMisses++;
  const value = computeEdgePaths(from, to, edge, headSize);
  edgePathCache.set(key, value);
  if (edgePathCache.size > EDGE_PATH_CACHE_CAPACITY) {
    const oldest = edgePathCache.keys().next();
    if (!oldest.done) edgePathCache.delete(oldest.value);
  }
  return value;
}
