import { portReach } from "../../../src/domain/shape-outlines";
import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import type { Board, CanvasFrame, Card, InkShape } from "../types";
import { type BindTargetKind, type SnapAnchor, SNAP_ANCHORS } from "../../../src/domain/board-values";
import { boundsCenter, rotatePoint } from "./planeGeometry";
import { isClosedShape } from "./rigShapes";
import { inkShapeBounds } from "./inkShapeBounds";

export interface SnapTarget {
  readonly kind: BindTargetKind;
  readonly id: string;
  readonly bounds: Bounds;
  readonly rotation: number;
  readonly outline: Outline;
}

const ANCHOR_DIR: Readonly<Record<SnapAnchor, Point>> = {
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
  nw: { x: -1, y: -1 },
};

export const targetKey = (kind: BindTargetKind, id: string): string => `${kind}:${id}`;
export const targetKeyOf = (t: Pick<SnapTarget, "kind" | "id">): string => targetKey(t.kind, t.id);

export function portPoint(t: SnapTarget, anchor: SnapAnchor): Point {
  const dir = ANCHOR_DIR[anchor];
  const reach = portReach(t.outline, dir);
  const c = boundsCenter(t.bounds);
  const p = { x: c.x + (dir.x * reach * t.bounds.w) / 2, y: c.y + (dir.y * reach * t.bounds.h) / 2 };
  return rotatePoint(p, c, t.rotation);
}

export const snapPorts = (t: SnapTarget): readonly { readonly anchor: SnapAnchor; readonly point: Point }[] =>
  SNAP_ANCHORS.map((anchor) => ({ anchor, point: portPoint(t, anchor) }));

export const cardTarget = (c: Card): SnapTarget => ({ kind: "card", id: c.id, bounds: c.frame, rotation: 0, outline: "rect" });

export const frameTarget = (f: CanvasFrame): SnapTarget => ({ kind: "frame", id: f.id, bounds: f, rotation: 0, outline: "rect" });

export function shapeTarget(s: InkShape): SnapTarget | undefined {
  const closed = isClosedShape(s);
  if (!closed && (s.kind !== "text" || s.text.trim().length === 0)) return undefined;
  return { kind: "shape", id: s.id, bounds: inkShapeBounds(s), rotation: s.rotation ?? 0, outline: closed ? s.kind : "rect" };
}

export function snapTargets(board: Pick<Board, "cards" | "frames" | "ink">): SnapTarget[] {
  const out = board.cards.map(cardTarget);
  for (const f of board.frames) out.push(frameTarget(f));
  for (const s of board.ink) {
    const target = shapeTarget(s);
    if (target) out.push(target);
  }
  return out;
}

export const targetMap = (targets: readonly SnapTarget[]): ReadonlyMap<string, SnapTarget> => new Map(targets.map((t) => [targetKeyOf(t), t]));
