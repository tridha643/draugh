import type { BoardState, CardRecord } from "./board.ts";
import type { CanvasShape } from "./canvas-shapes.ts";
import type { MarkRecord, MarkTargetRef } from "./mark-record.ts";
import { NOTE_BOX, type SnapAnchor } from "./board-values.ts";
import { pointsBounds, shapeBounds } from "./canvas.ts";
import type { Bounds, Size } from "./geo.ts";
import { edgeTargetId } from "./mark-targets.ts";

export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];

const PLACEMENT_GAP = 64;
const PUSH_STEPS = 12;

const AUTO_ORDER: ReadonlyArray<Side> = ["right", "bottom", "left", "top"];

const SIDE_DIR = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
} satisfies Record<Side, { readonly x: number; readonly y: number }>;

export const SIDE_PORT = { top: "n", right: "e", bottom: "s", left: "w" } satisfies Record<Side, SnapAnchor>;

export const OPPOSITE_SIDE = { top: "bottom", right: "left", bottom: "top", left: "right" } satisfies Record<
  Side,
  Side
>;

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

export const refBounds = (scene: Scene, ref: MarkTargetRef): Bounds | null => {
  const b = FINDERS[ref.kind](scene, ref.id);
  return b === undefined ? null : { x: b.x, y: b.y, w: b.w, h: b.h };
};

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

const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const noteBox = (mark: MarkRecord): Bounds => ({ ...mark.anchor, ...(mark.noteSize ?? NOTE_BOX) });

export const placementObstacles = (board: Scene): ReadonlyArray<Bounds> => [
  ...board.cards.map((c) => c.frame),
  ...board.canvasShapes.filter((s) => s.kind !== "line" && s.kind !== "arrow").map(shapeBounds),
  ...board.marks.filter((m) => m.status === "open").map(noteBox),
];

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

interface Placement {
  readonly side: Side;
  readonly box: Bounds;
}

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

const CARD_GUTTER = 120;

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

const cardObstacles = (board: Scene): ReadonlyArray<Bounds> => [
  ...board.cards.map((card) => card.frame),
  ...board.canvasFrames.map(normalizedBounds),
  ...board.canvasShapes.map(rotatedShapeBounds),
  ...board.agentPrimitives.map(normalizedBounds),
];

const MAX_COLUMN_H = 1920;

const openSlot = (frames: ReadonlyArray<Bounds>, x: number, top: number, size: Size): number => {
  // why: walk the column once, because rechecking the same fractional edge after a jump can stall on rounding.
  const column = frames
    .filter((f) => x < f.x + f.w + CARD_GUTTER && f.x < x + size.w + CARD_GUTTER)
    .sort((a, b) => a.y - b.y);
  let y = top;
  for (const f of column) {
    if (y + size.h + CARD_GUTTER <= f.y) break;
    y = Math.max(y, f.y + f.h + CARD_GUTTER);
  }
  return y;
};

export const autoCardOrigin = (
  frames: ReadonlyArray<Bounds>,
  parent: Bounds | null,
  size: Size,
  grandparent: Bounds | null = null,
) => {
  if (frames.length === 0) return { x: 0, y: 0 };
  if (parent === null) {
    return {
      x: Math.max(...frames.map((f) => f.x + f.w)) + CARD_GUTTER,
      y: Math.min(...frames.map((f) => f.y)),
    };
  }
  const isFull = (y: number) => y !== parent.y && y + size.h > parent.y + MAX_COLUMN_H;
  const right = parent.x + parent.w + CARD_GUTTER;
  const step = size.w + CARD_GUTTER;
  const left = parent.x - step;
  // why: a branch grows away from its grandparent, or a child would land under it with a link that runs backwards.
  const leftward = grandparent !== null && grandparent.x > parent.x;
  const outward = frames.map((_, i) => (leftward ? left - step * i : right + step * i));
  for (const x of grandparent === null ? [right, left, ...outward] : outward) {
    const y = openSlot(frames, x, parent.y, size);
    if (!isFull(y)) return { x, y };
  }
  const x = leftward ? left : right;
  return { x, y: openSlot(frames, x, parent.y, size) };
};

export const childOrigin = (board: Scene, parentId: string | undefined, size: Size) => {
  const frameOf = (id: string | undefined) => board.cards.find((card) => card.id === id)?.frame ?? null;
  const grandparent = frameOf(board.edges.find((edge) => edge.to === parentId)?.from);
  return autoCardOrigin(cardObstacles(board), frameOf(parentId), size, grandparent);
};
