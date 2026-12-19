import { Effect, Schema } from "effect";
import type {
  CanvasFrameInput,
  CanvasShapeInput,
  Caller,
  FramePatch,
  MutateCanvasRequest,
  ShapePatch,
} from "../domain/api.ts";
import {
  agentColorOf,
  CanvasShape,
  CanvasFrame,
  TextStyleFields,
  LineStyleFields,
  type Point,
} from "../domain/board.ts";
import { freshId, shapeSeed } from "../domain/canvas.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";

/** Items in `current` order with same-id `items` swapped in place, then the new ids appended (last duplicate wins). */
const upsertById = <T extends { readonly id: string }>(current: ReadonlyArray<T>, items: ReadonlyArray<T>): T[] => {
  const byId = new Map(items.map((item) => [item.id, item]));
  const existing = new Set(current.map((item) => item.id));
  return [
    ...current.map((item) => byId.get(item.id) ?? item),
    ...[...byId.values()].filter((i) => !existing.has(i.id)),
  ];
};

/** Each input with its own id, or the next free `<prefix><n>`; ids stay unique across the batch. */
export const withIds = <T extends { readonly id?: string }>(
  inputs: ReadonlyArray<T>,
  current: ReadonlyArray<{ readonly id: string }>,
  prefix: string,
): ReadonlyArray<{ readonly input: T; readonly id: string }> => {
  const taken = new Set([...current.map((c) => c.id), ...inputs.flatMap((i) => (i.id === undefined ? [] : [i.id]))]);
  return inputs.map((input) => {
    const id = input.id ?? freshId(prefix, taken);
    taken.add(id);
    return { input, id };
  });
};

const requireIds = (
  current: ReadonlyArray<{ readonly id: string }>,
  ids: ReadonlyArray<string>,
  noun: string,
): Effect.Effect<void, NotFoundError> => {
  const known = new Set(current.map((c) => c.id));
  const missing = ids.filter((id) => !known.has(id));
  return missing.length === 0
    ? Effect.void
    : Effect.fail(new NotFoundError({ message: `${noun} ${missing.join(", ")} not found` }));
};

const patchFrame = (frame: CanvasFrame, patch: FramePatch): CanvasFrame => {
  const { id: _id, dx = 0, dy = 0, ...fields } = patch;
  return Schema.decodeUnknownSync(CanvasFrame)(withoutNulls({ ...frame, x: frame.x + dx, y: frame.y + dy, ...fields }));
};

const without = <T extends { readonly id: string }>(current: ReadonlyArray<T>, ids: ReadonlyArray<string> = []) => {
  const drop = new Set(ids);
  return current.filter((item) => !drop.has(item.id));
};

/**
 * `current` after a browser's upserts and deletes. With `order`, items follow it, and an item the browser does not
 * know stays right after the one it followed.
 */
export const changeItems = <T extends { readonly id: string }>(
  current: ReadonlyArray<T>,
  upserts: ReadonlyArray<T>,
  deleteIds: ReadonlyArray<string>,
  order: ReadonlyArray<string> = [],
): ReadonlyArray<T> => {
  const rank = new Map(order.map((id, index) => [id, index]));
  let last = -1;
  return without(upsertById(current, upserts), deleteIds)
    .map((item) => ({ item, rank: (last = rank.get(item.id) ?? last) }))
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
};

/** Frames after the request's upserts (`fr-<n>` ids when absent), patches, and deletes. */
export const editFrames = Effect.fn(function* (current: ReadonlyArray<CanvasFrame>, req: MutateCanvasRequest) {
  const inputs = withIds<CanvasFrameInput>(req.upsertFrames ?? [], current, "fr-");
  const upserted = upsertById(
    current,
    inputs.map(({ input, id }) => ({ ...input, id })),
  );
  const patches = req.patchFrames ?? [];
  yield* requireIds(
    upserted,
    patches.map((p) => p.id),
    "frame",
  );
  const patched = patches.reduce(
    (frames, patch) => frames.map((f) => (f.id === patch.id ? patchFrame(f, patch) : f)),
    upserted,
  );
  return without(patched, req.deleteFrameIds);
});

type Family = "stroke" | "text" | "rough";

const familyOf = (shape: CanvasShape): Family =>
  shape.kind === "stroke" || shape.kind === "text" ? shape.kind : "rough";

const SHARED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "id",
  "dx",
  "dy",
  "color",
  "strokeWidth",
  "opacity",
  "rotation",
  "sectionAnchor",
  "cardId",
  "parentId",
  "groupId",
  "locked",
]);
const FAMILY_PATCH_KEYS = {
  stroke: new Set(["size", "highlighter"]),
  text: new Set(["x", "y", "text", "size", ...Object.keys(TextStyleFields)]),
  rough: new Set([
    ...Object.keys(TextStyleFields),
    ...Object.keys(LineStyleFields),
    "label",
    "x1",
    "y1",
    "x2",
    "y2",
    "strokeStyle",
    "routing",
    "fillStyle",
    "curve",
    "startBinding",
    "endBinding",
  ]),
} satisfies Record<Family, ReadonlySet<string>>;

const shift = (p: Point, dx: number, dy: number): Point => ({ x: p.x + dx, y: p.y + dy });

export const translated = (shape: CanvasShape, dx: number, dy: number): CanvasShape => {
  if (shape.kind === "stroke")
    return { ...shape, points: shape.points.map(([x, y, p]) => [x + dx, y + dy, p] as const) };
  if (shape.kind === "text") return { ...shape, x: shape.x + dx, y: shape.y + dy };
  const curve = shape.curve === undefined ? {} : { curve: shift(shape.curve, dx, dy) };
  return {
    ...shape,
    x1: shape.x1 + dx,
    y1: shape.y1 + dy,
    x2: shape.x2 + dx,
    y2: shape.y2 + dy,
    ...curve,
    ...(shape.waypoints && { waypoints: shape.waypoints.map((p) => shift(p, dx, dy)) }),
  };
};

const movesAny = (patch: ShapePatch, keys: ReadonlyArray<keyof ShapePatch>): boolean =>
  keys.some((key) => patch[key] !== undefined);

/** A translated or re-placed endpoint comes loose from its port, unless the same patch re-binds it. */
const detached = (patch: ShapePatch) => ({
  ...(movesAny(patch, ["dx", "dy", "x1", "y1"]) ? { startBinding: null } : {}),
  ...(movesAny(patch, ["dx", "dy", "x2", "y2"]) ? { endBinding: null } : {}),
});

const withoutNulls = (value: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null));

/** The patch's fields over the moved shape; `null` drops the key. */
const overlaid = (shape: CanvasShape, patch: ShapePatch, caller: Caller): Readonly<Record<string, unknown>> => {
  const { id: _id, dx = 0, dy = 0, ...fields } = patch;
  const color = caller.kind === "agent" && fields.color !== undefined ? { color: agentColorOf(fields.color) } : {};
  const clearRuns = fields.text !== undefined || fields.label !== undefined ? { richText: null } : {};
  return withoutNulls({ ...translated(shape, dx, dy), ...detached(patch), ...clearRuns, ...fields, ...color });
};

/** Every patch field is decoded with its shape field's own schema, so the merged shape always decodes. */
const decodeShape = Schema.decodeUnknownSync(CanvasShape);

const patchShape = (
  shape: CanvasShape,
  patch: ShapePatch,
  caller: Caller,
): Effect.Effect<CanvasShape, BadRequestError> => {
  const stray = Object.keys(patch).filter(
    (k) => !SHARED_PATCH_KEYS.has(k) && !FAMILY_PATCH_KEYS[familyOf(shape)].has(k),
  );
  if (stray.length === 0) return Effect.succeed(decodeShape(overlaid(shape, patch, caller)));
  return Effect.fail(
    new BadRequestError({
      message: `shape ${shape.id} is a ${shape.kind}; ${stray.join(", ")} does not apply`,
      issues: stray.map((key) => ({ path: `patchShapes.${shape.id}.${key}`, message: `not a ${shape.kind} field` })),
    }),
  );
};

/** A shape input with its id and seed filled in; agent colors default to cobalt and never take the human's crimson. */
const toShape = (input: CanvasShapeInput, id: string, caller: Caller): CanvasShape => {
  const seed = input.seed ?? shapeSeed(id);
  return caller.kind === "agent" ? { ...input, id, seed, color: agentColorOf(input.color) } : { ...input, id, seed };
};

/** Shapes after the request's upserts (`sh-<n>` ids when absent), patches, and deletes. */
export const editShapes = Effect.fn(function* (
  current: ReadonlyArray<CanvasShape>,
  req: MutateCanvasRequest,
  caller: Caller,
) {
  const inputs = withIds<CanvasShapeInput>(req.upsertShapes ?? [], current, "sh-");
  let shapes = upsertById(
    current,
    inputs.map(({ input, id }) => toShape(input, id, caller)),
  );
  const patches = req.patchShapes ?? [];
  yield* requireIds(
    shapes,
    patches.map((p) => p.id),
    "shape",
  );
  for (const patch of patches) {
    shapes = yield* Effect.forEach(shapes, (s) =>
      s.id === patch.id ? patchShape(s, patch, caller) : Effect.succeed(s),
    );
  }
  return without(shapes, req.deleteShapeIds);
});
