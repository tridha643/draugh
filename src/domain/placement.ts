import type { BoardState, CanvasShape, CardRecord, MarkRecord, MarkTargetRef, SnapAnchor } from "./board.ts";
import { pointsBounds, shapeBounds, type Bounds, type Size } from "./canvas.ts";
import { edgeTargetId } from "./mark-targets.ts";

/**
 * Collision-free placement beside a board object, shared by agent sticky notes and canvas callouts so agents
 * name what they point at instead of doing pixel math.
 */
export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];

/** Default sticky-note footprint (`web/src/engine/notes.ts` `NOTE_W` x `NOTE_H`). */
export const NOTE_BOX = { w: 208, h: 72 } as const;

/** Gap between a target and what is placed beside it; each blocked attempt pushes one more gap outward. */
const PLACEMENT_GAP = 64;
const PUSH_STEPS = 12;

/** Auto placement prefers reading order: right of the target, then below, left, and above. */
const AUTO_ORDER: ReadonlyArray<Side> = ["right", "bottom", "left", "top"];

const SIDE_DIR = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
} satisfies Record<Side, { readonly x: number; readonly y: number }>;

/** Perimeter port on each side of a box. */
export const SIDE_PORT = { top: "n", right: "e", bottom: "s", left: "w" } satisfies Record<Side, SnapAnchor>;

export const OPPOSITE_SIDE = { top: "bottom", right: "left", bottom: "top", left: "right" } satisfies Record<
  Side,
  Side
>;

/** Everything on the board that takes up space, without card bodies. */
export interface Scene extends Pick<
  BoardState,
  "edges" | "canvasShapes" | "canvasFrames" | "agentPrimitives" | "marks"
> {
  readonly cards: ReadonlyArray<Pick<CardRecord, "id" | "frame">>;
}

const centerOf = (b: Bounds): readonly [number, number] => [b.x + b.w / 2, b.y + b.h / 2];

const normalizedBounds = (b: Bounds): Bounds =>
  pointsBounds([
    [b.x, b.y],
    [b.x + b.w, b.y + b.h],
  ]);

const edgeBounds = (scene: Scene, id: string): Bounds | undefined => {
  const edge = scene.edges.find((e) => edgeTargetId(e) === id);
  const from = scene.cards.find((c) => c.id === edge?.from);
  const to = scene.cards.find((c) => c.id === edge?.to);
  return from === undefined || to === undefined ? undefined : pointsBounds([centerOf(from.frame), centerOf(to.frame)]);
};

const FINDERS = {
  card: (scene, id) => scene.cards.find((c) => c.id === id)?.frame,
  frame: (scene, id) => scene.canvasFrames.find((f) => f.id === id),
  shape: (scene, id) => {
    const shape = scene.canvasShapes.find((s) => s.id === id);
    return shape === undefined ? undefined : shapeBounds(shape);
  },
  primitive: (scene, id) => {
    const p = scene.agentPrimitives.find((item) => item.id === id);
    return p === undefined ? undefined : normalizedBounds(p);
  },
  edge: edgeBounds,
} satisfies Record<MarkTargetRef["kind"], (scene: Scene, id: string) => Bounds | undefined>;

/** World bounds of the object `ref` names, or `null` when the board holds no such object. */
export const refBounds = (scene: Scene, ref: MarkTargetRef): Bounds | null => {
  const b = FINDERS[ref.kind](scene, ref.id);
  return b === undefined ? null : { x: b.x, y: b.y, w: b.w, h: b.h };
};

/** Smallest box holding every box; an empty box at the origin for none. */
export const unionBounds = (boxes: ReadonlyArray<Bounds>): Bounds =>
  pointsBounds(
    boxes.flatMap((b) => [
      [b.x, b.y],
      [b.x + b.w, b.y + b.h],
    ]),
  );

export const grownBounds = (b: Bounds, pad: number): Bounds => ({
  x: b.x - pad,
  y: b.y - pad,
  w: b.w + pad * 2,
  h: b.h + pad * 2,
});

/** True when the boxes share interior area; touching edges do not overlap. */
const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const noteBox = (mark: MarkRecord): Bounds => ({ ...mark.anchor, ...(mark.noteSize ?? NOTE_BOX) });

/** What a placed note or label must not cover: cards, closed and text canvas shapes, and open sticky notes. */
export const placementObstacles = (board: Scene): ReadonlyArray<Bounds> => [
  ...board.cards.map((c) => c.frame),
  ...board.canvasShapes.filter((s) => s.kind !== "line" && s.kind !== "arrow").map(shapeBounds),
  ...board.marks.filter((m) => m.status === "open").map(noteBox),
];

/** `size` centered on `side` of `target`, `distance` away from its edge. */
const besideBox = (target: Bounds, size: Size, side: Side, distance: number): Bounds => {
  const dir = SIDE_DIR[side];
  const [cx, cy] = centerOf(target);
  return {
    x: cx - size.w / 2 + dir.x * (target.w / 2 + distance + size.w / 2),
    y: cy - size.h / 2 + dir.y * (target.h / 2 + distance + size.h / 2),
    w: size.w,
    h: size.h,
  };
};

export interface Placement {
  readonly side: Side;
  readonly box: Bounds;
}

/**
 * A `size` box beside `target` that clears every obstacle: on `side` when given, else on the first clear side
 * in reading order. Blocked attempts push outward one gap at a time; past that it lands at the nearest spot.
 */
export const placeBeside = (target: Bounds, size: Size, obstacles: ReadonlyArray<Bounds>, side?: Side): Placement => {
  const sides = side === undefined ? AUTO_ORDER : [side];
  for (let step = 1; step <= PUSH_STEPS; step += 1) {
    for (const s of sides) {
      const box = besideBox(target, size, s, step * PLACEMENT_GAP);
      if (!obstacles.some((o) => overlaps(o, box))) return { side: s, box };
    }
  }
  const fallback = side ?? "right";
  return { side: fallback, box: besideBox(target, size, fallback, PLACEMENT_GAP) };
};

/** Gap between auto-placed cards; the design guide's layout uses the same gutter. */
const CARD_GUTTER = 120;

/** The web canvas rotates ink around the center of its unrotated box. */
const rotatedShapeBounds = (shape: CanvasShape): Bounds => {
  const box = shapeBounds(shape);
  if (shape.rotation === undefined) return box;
  const [cx, cy] = centerOf(box);
  const cos = Math.abs(Math.cos(shape.rotation));
  const sin = Math.abs(Math.sin(shape.rotation));
  const w = box.w * cos + box.h * sin;
  const h = box.w * sin + box.h * cos;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
};

/** Keep a new card clear of whole drawing frames, including their blank space, and unframed ink. */
export const cardObstacles = (board: Scene): ReadonlyArray<Bounds> => [
  ...board.cards.map((card) => card.frame),
  ...board.canvasFrames.map(normalizedBounds),
  ...board.canvasShapes.map(rotatedShapeBounds),
  ...board.agentPrimitives.map(normalizedBounds),
];

/**
 * Where a new card of `size` lands when its writer omits `frame`. A child joins its parent's fan-out column, one
 * gutter right of the parent: level with the parent when that spot is clear, else below the column's earlier
 * cards or drawings. A root card (`parent` null) extends the top row one gutter right of all occupied bounds.
 * An empty board starts at the origin.
 */
export const autoCardOrigin = (frames: ReadonlyArray<Bounds>, parent: Bounds | null, size: Size) => {
  if (frames.length === 0) return { x: 0, y: 0 };
  if (parent === null) {
    return {
      x: Math.max(...frames.map((f) => f.x + f.w)) + CARD_GUTTER,
      y: Math.min(...frames.map((f) => f.y)),
    };
  }
  const x = parent.x + parent.w + CARD_GUTTER;
  // Walk the column once. Rechecking the same fractional edge after a jump can stall on rounding.
  const column = frames
    .filter((f) => x < f.x + f.w + CARD_GUTTER && f.x < x + size.w + CARD_GUTTER)
    .sort((a, b) => a.y - b.y);
  let y = parent.y;
  for (const f of column) {
    if (y + size.h + CARD_GUTTER <= f.y) break;
    y = Math.max(y, f.y + f.h + CARD_GUTTER);
  }
  return { x, y };
};
