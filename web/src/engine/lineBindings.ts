import type { Point } from "../../../src/domain/geo";
import type { ArrowBinding, Board, InkShape } from "../types";
import { moveEndpoint, lineEndpoints } from "./lineHandles";
import { type SnapTarget, targetKey, snapTargets } from "./snapTargets";
import { type SnapHit, type SnapTargetIndex, findSnapIndexed, findSnap } from "./snap";

export type LineInk = Extract<InkShape, { x1: number }> & { readonly kind: "line" | "arrow" };
export type LineEnd = "start" | "end";

export const isLineInk = (s: InkShape): s is LineInk => s.kind === "line" || s.kind === "arrow";

const BINDING_KEY = { start: "startBinding", end: "endBinding" } as const;

export const bindingKey = (b: ArrowBinding): string => targetKey(b.targetKind, b.targetId);

export const bindingFor = (hit: SnapHit): ArrowBinding => ({ targetKind: hit.target.kind, targetId: hit.target.id, anchor: hit.anchor });

export const lineEnd = (line: LineInk, end: LineEnd): Point => lineEndpoints(line)[end];

export function placeEndpoint<S extends LineInk>(line: S, end: LineEnd, p: Point, hit: SnapHit | null): S {
  const placed: LineInk = moveEndpoint(line, end, hit ? hit.point : p);
  const { [BINDING_KEY[end]]: _old, ...moved } = placed;
  return (hit ? { ...moved, [BINDING_KEY[end]]: bindingFor(hit) } : moved) as S;
}

export const otherEndKey = (line: LineInk, end: LineEnd): string | null => {
  const other = line[BINDING_KEY[end === "start" ? "end" : "start"]];
  return other ? bindingKey(other) : null;
};

export function snapLineEnds<S extends LineInk>(
  line: S,
  targets: readonly SnapTarget[] | SnapTargetIndex,
  threshold: number,
  carried: ReadonlySet<string>,
): { line: S; hits: SnapHit[] } {
  let out = line;
  const hits: SnapHit[] = [];
  const indexed = !Array.isArray(targets);
  for (const end of ["start", "end"] as const) {
    const held = out[BINDING_KEY[end]];
    if (held && carried.has(bindingKey(held))) continue;
    const p = lineEnd(out, end);
    const hit = indexed
      ? findSnapIndexed(p, targets as SnapTargetIndex, threshold, otherEndKey(out, end))
      : findSnap(p, targets as readonly SnapTarget[], threshold, otherEndKey(out, end));
    if (hit) hits.push(hit);
    out = placeEndpoint(out, end, p, hit);
  }
  return { line: out, hits };
}

export function rebindMovedLines(board: Board, lineIds: ReadonlySet<string>, carried: ReadonlySet<string>, threshold: number): Board {
  if (lineIds.size === 0) return board;
  const targets = snapTargets(board);
  const ink = board.ink.map((s) => (lineIds.has(s.id) && isLineInk(s) ? snapLineEnds(s, targets, threshold, carried).line : s));
  return { ...board, ink };
}
