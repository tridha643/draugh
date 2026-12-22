import { waypointBounds } from "./spline.ts";
import { portReach, type Outline } from "./geo.ts";
import type { ArrowBinding, CanvasFrame, CanvasShape, CardRecord, Point, SnapAnchor } from "./board.ts";
import { TEXT_ADVANCE } from "./text-fonts.ts";

/**
 * Server-side twin of the web canvas geometry (`web/src/engine/rigging.ts` bounds and `web/src/engine/snap.ts`
 * ports), so agent mutations land bound arrow endpoints exactly where the browser would.
 */
export interface Size {
  readonly w: number;
  readonly h: number;
}

export interface Bounds extends Size {
  readonly x: number;
  readonly y: number;
}

type TextShape = Extract<CanvasShape, { kind: "text" }>;
type RoughShape = Extract<CanvasShape, { x1: number }>;
type LineShape = RoughShape & { readonly kind: "line" | "arrow" };
type ClosedShape = RoughShape & { readonly kind: Outline };

const TEXT_LEADING = 1.25;

const boundsCenter = (b: Bounds): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

const rotatePoint = (p: Point, c: Point, rad: number): Point => {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
};

/** Bounding box of world points; no points means an empty box at the origin. */
export const pointsBounds = (points: ReadonlyArray<readonly [number, number, number?]>): Bounds => {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [px, py] of points) {
    x = Math.min(x, px);
    y = Math.min(y, py);
    right = Math.max(right, px);
    bottom = Math.max(bottom, py);
  }
  return { x, y, w: right - x, h: bottom - y };
};

export const textExtent = (text: string, size: number, font: TextShape["fontFamily"] = "excalidraw"): Size => {
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((l) => l.length));
  return { w: longest * size * TEXT_ADVANCE[font], h: size * TEXT_LEADING * lines.length };
};

/** Text box with its baseline at `y`. */
const textBounds = (s: TextShape): Bounds => ({ x: s.x, y: s.y - s.size, ...textExtent(s.text, s.size, s.fontFamily) });

/** Control point of a curved line: a bare `curve` means curved unless `routing` says straight or elbow. */
const curveControl = (s: RoughShape): Point | null =>
  s.curve !== undefined && (s.routing === undefined || s.routing === "curved") ? s.curve : null;

/** Values a quadratic `a -> c -> b` takes along one axis at its ends and at its extreme (clamped into the curve). */
const quadExtent = (a: number, c: number, b: number): readonly [number, number, number] => {
  const den = a - 2 * c + b;
  const t = den === 0 ? 0 : Math.min(1, Math.max(0, (a - c) / den));
  return [a, b, (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b];
};

const roughBounds = (s: RoughShape): Bounds => {
  if (isLine(s) && s.waypoints?.length) return waypointBounds(s);
  const c = curveControl(s);
  if (c === null) {
    return pointsBounds([
      [s.x1, s.y1],
      [s.x2, s.y2],
    ]);
  }
  const xs = quadExtent(s.x1, c.x, s.x2);
  const ys = quadExtent(s.y1, c.y, s.y2);
  return pointsBounds([
    [xs[0], ys[0]],
    [xs[1], ys[1]],
    [xs[2], ys[2]],
  ]);
};

/** Unrotated world bounds: stroke point extents, the text box, or the rough shape's (curved) span. */
export const shapeBounds = (s: CanvasShape): Bounds => {
  if (s.kind === "stroke") return pointsBounds(s.points);
  if (s.kind === "text") return textBounds(s);
  return roughBounds(s);
};

const isLine = (s: CanvasShape): s is LineShape => s.kind === "line" || s.kind === "arrow";
const isClosed = (s: CanvasShape): s is ClosedShape => "x1" in s && !isLine(s);

/** Anything a line endpoint can glue to; `bounds` is unrotated. */
interface SnapTarget {
  readonly bounds: Bounds;
  readonly rotation: number;
  readonly outline: Outline;
}

/** Direction of each port from the target's center, in half-extents. */
const ANCHOR_DIR = {
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
  nw: { x: -1, y: -1 },
} satisfies Record<SnapAnchor, Point>;

/** World point of one perimeter port, honoring the target's rotation. */
const portPoint = (t: SnapTarget, anchor: SnapAnchor): Point => {
  const dir = ANCHOR_DIR[anchor];
  const reach = portReach(t.outline, dir);
  const c = boundsCenter(t.bounds);
  return rotatePoint(
    { x: c.x + (dir.x * reach * t.bounds.w) / 2, y: c.y + (dir.y * reach * t.bounds.h) / 2 },
    c,
    t.rotation,
  );
};

/** What bound endpoints can glue to: cards, grouping frames, and closed canvas shapes. */
interface BindingScene {
  readonly cards: ReadonlyArray<Pick<CardRecord, "id" | "frame">>;
  readonly frames: ReadonlyArray<CanvasFrame>;
  readonly ink: ReadonlyArray<CanvasShape>;
}

type TargetResolver = (binding: ArrowBinding) => SnapTarget | undefined;

const boxTarget = (bounds: Bounds): SnapTarget => ({ bounds, rotation: 0, outline: "rect" });

const sceneTargets = (scene: BindingScene): TargetResolver => {
  const targets = new Map<string, SnapTarget>();
  for (const c of scene.cards) targets.set(`card:${c.id}`, boxTarget(c.frame));
  for (const f of scene.frames) targets.set(`frame:${f.id}`, boxTarget(f));
  for (const s of scene.ink) {
    if (isClosed(s))
      targets.set(`shape:${s.id}`, { bounds: shapeBounds(s), rotation: s.rotation ?? 0, outline: s.kind });
    else if (s.kind === "text" && s.text.trim() !== "") {
      targets.set(`shape:${s.id}`, { bounds: shapeBounds(s), rotation: s.rotation ?? 0, outline: "rect" });
    }
  }
  return (b) => targets.get(`${b.targetKind}:${b.targetId}`);
};

/** A rotated line with its rotation baked into the endpoints (and curve), as the web does before re-laying it. */
const unrotated = (s: LineShape): LineShape => {
  const rot = s.rotation ?? 0;
  if (rot === 0) return s;
  const c = boundsCenter(shapeBounds(s));
  const a = rotatePoint({ x: s.x1, y: s.y1 }, c, rot);
  const b = rotatePoint({ x: s.x2, y: s.y2 }, c, rot);
  const curve = s.curve === undefined ? {} : { curve: rotatePoint(s.curve, c, rot) };
  return {
    ...s,
    x1: a.x,
    y1: a.y,
    x2: b.x,
    y2: b.y,
    rotation: 0,
    ...curve,
    ...(s.waypoints && { waypoints: s.waypoints.map((p) => rotatePoint(p, c, rot)) }),
  };
};

interface EndState {
  readonly point: Point;
  readonly binding: ArrowBinding | undefined;
}

const followEnd = (binding: ArrowBinding | undefined, resolve: TargetResolver, current: Point): EndState => {
  const target = binding === undefined ? undefined : resolve(binding);
  return target === undefined || binding === undefined
    ? { point: current, binding: undefined }
    : { point: portPoint(target, binding.anchor), binding };
};

/** A bound line re-laid onto its targets' ports; bindings to items that no longer exist come loose. */
const followLine = (line: LineShape, resolve: TargetResolver): LineShape => {
  const { startBinding, endBinding, ...base } = unrotated(line);
  const a = followEnd(startBinding, resolve, { x: base.x1, y: base.y1 });
  const b = followEnd(endBinding, resolve, { x: base.x2, y: base.y2 });
  const shift = {
    x: (a.point.x - base.x1 + b.point.x - base.x2) / 2,
    y: (a.point.y - base.y1 + b.point.y - base.y2) / 2,
  };
  return {
    ...base,
    x1: a.point.x,
    y1: a.point.y,
    x2: b.point.x,
    y2: b.point.y,
    ...(base.curve === undefined ? {} : { curve: { x: base.curve.x + shift.x, y: base.curve.y + shift.y } }),
    ...(base.waypoints && { waypoints: base.waypoints.map((p) => ({ x: p.x + shift.x, y: p.y + shift.y })) }),
    ...(a.binding === undefined ? {} : { startBinding: a.binding }),
    ...(b.binding === undefined ? {} : { endBinding: b.binding }),
  };
};

const isBound = (s: CanvasShape): s is LineShape =>
  isLine(s) && (s.startBinding !== undefined || s.endBinding !== undefined);

/** The web board invariant on the server: every bound endpoint sits on its target's port, none points at a missing item. */
export const followBindings = (scene: BindingScene): ReadonlyArray<CanvasShape> => {
  const resolve = sceneTargets(scene);
  return scene.ink.map((s) => (isBound(s) ? followLine(s, resolve) : s));
};

/** Include the boundary so a zero-length connector and a line on the edge both count. */
export const boundsTouch = (a: Bounds, b: Bounds): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** Check the final positions, including endpoints that followed moved targets. */
export const connectorWarnings = (scene: BindingScene, changed: ReadonlyArray<CanvasShape>): string[] => {
  const resolve = sceneTargets(scene);
  const warnings: string[] = [];
  for (const s of changed) {
    if (!isLine(s) || !s.startBinding || !s.endBinding) continue;
    const a = resolve(s.startBinding);
    const b = resolve(s.endBinding);
    if (a && b && boundsTouch(a.bounds, b.bounds)) {
      warnings.push(
        `Connector ${s.id} may be hidden. Leave a gap between ${s.startBinding.targetId} and ${s.endBinding.targetId}.`,
      );
    }
  }
  return warnings;
};

const contains = (f: Bounds, p: Point): boolean => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;

export const enclosingFrames = (frames: ReadonlyArray<CanvasFrame>, bounds: Bounds) => {
  const center = boundsCenter(bounds);
  return frames.filter((frame) => contains(frame, center));
};

/** Compute each center once, even when many frames overlap. */
export const frameContents = (
  frames: ReadonlyArray<CanvasFrame>,
  cards: ReadonlyArray<Pick<CardRecord, "id" | "frame">>,
  ink: ReadonlyArray<{ readonly id: string; readonly bounds: Bounds }>,
) => {
  const cardCenters = cards.map((c) => ({ id: c.id, center: boundsCenter(c.frame) }));
  const shapeCenters = ink.map((s) => ({ id: s.id, center: boundsCenter(s.bounds) }));
  return frames.map((frame) => ({
    ...frame,
    cardIds: cardCenters.filter((c) => contains(frame, c.center)).map((c) => c.id),
    shapeIds: shapeCenters.filter((s) => contains(frame, s.center)).map((s) => s.id),
  }));
};

/** Deterministic non-zero roughjs seed from a shape id (FNV-1a), so an agent shape never re-jitters. */
export const shapeSeed = (id: string): number => {
  let h = 0x811c9dc5;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return (h >>> 1) + 1;
};

/** First `<prefix><n>` (n from `taken.size + 1`) not already taken. */
export const freshId = (prefix: string, taken: ReadonlySet<string>): string => {
  let n = taken.size + 1;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
};
