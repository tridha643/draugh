import { Predicate, Result, Schema, SchemaIssue } from "effect";
import { CanvasDrawRequest, type Caller, MutateCanvasRequest, type ShapePatch } from "../../domain/api.ts";
import { settleInk, shapeSeed } from "../../domain/canvas.ts";
import { strayPatchKeys, strayPatchMessage, agentPrimitive, toShape, withIds } from "../../domain/canvas-input.ts";
import {
  type AgentPrimitive,
  agentColorOf,
  type ArrowBinding,
  CanvasFrame,
  CanvasShape,
} from "../../domain/canvas-shapes.ts";
import type { CardRecord } from "../../domain/board.ts";
import { ROUGH_KINDS } from "../../domain/geo.ts";

interface Canvas {
  readonly canvasFrames: readonly CanvasFrame[];
  readonly canvasShapes: readonly CanvasShape[];
}

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const problemOf = (error: Schema.SchemaError, at: readonly PropertyKey[]): string => {
  const [issue] = formatIssues(error.issue).issues;
  const path = (issue?.path ?? []).map((step) => (Predicate.isObject(step) ? step.key : step));
  return `${[...at, ...path].map(String).join(".")}: ${issue?.message}`;
};

type Checked<A> = Result.Result<A, string>;

const decoded = <A>(schema: Schema.Decoder<A>, input: unknown, at: readonly PropertyKey[] = []): Checked<A> =>
  Result.mapError(Schema.decodeUnknownResult(schema)(input), (error) => problemOf(error, at));

const recordOf = (body: unknown): Readonly<Record<string, unknown>> => (Predicate.isObject(body) ? body : {});

// why: Boards saved before their items were checked can hold ids that no new item may have.
const SavedIds = Schema.Array(Schema.String);
const CanvasEditRequest = Schema.Struct({
  ...MutateCanvasRequest.fields,
  deleteShapeIds: Schema.optionalKey(SavedIds),
  deleteFrameIds: Schema.optionalKey(SavedIds),
});

export const workerCanvasEdit = (body: unknown, caller: Caller) => {
  // why: the Worker's own MCP tool used to call the lists of ids deleteShapes and deleteFrames.
  const { deleteShapes: deleteShapeIds, deleteFrames: deleteFrameIds, ...rest } = recordOf(body);
  const old = { ...(deleteShapeIds ? { deleteShapeIds } : {}), ...(deleteFrameIds ? { deleteFrameIds } : {}) };
  return Result.map(decoded(CanvasEditRequest, { ...old, ...rest }), (edit) => ({
    ...edit,
    patchShapes: (edit.patchShapes ?? []).map((patch) =>
      caller.kind === "agent" && patch.color !== undefined ? { ...patch, color: agentColorOf(patch.color) } : patch,
    ),
  }));
};

const Items = Schema.Array(Schema.Unknown);
const CanvasSave = Schema.Union([
  Schema.Struct({
    upsertShapes: Items,
    upsertFrames: Items,
    deleteShapeIds: SavedIds,
    deleteFrameIds: SavedIds,
    order: Schema.optionalKey(SavedIds),
  }),
  Schema.Struct({ ink: Items, frames: Items }),
]);

const seeded = <T>(item: T) =>
  Predicate.isObject(item) && Predicate.isString(item.id) && !Number.isFinite(item.seed)
    ? { ...item, seed: shapeSeed(item.id) }
    : item;

const isShape = Schema.is(CanvasShape);
const isFrame = Schema.is(CanvasFrame);

// why: a browser sends back what the Board already held, so a saved item that breaks a rule must not block the save.
const savedItems = <A extends { readonly id: string }>(
  schema: Schema.Decoder<A>,
  items: readonly unknown[],
  saved: readonly A[],
  list: string,
) => {
  const isItem = Schema.is(schema);
  const odd = new Set<unknown>(saved.filter((item) => !isItem(item)).map(({ id }) => id));
  return Result.all(
    items.map((item, index) =>
      Predicate.isObject(item) && odd.has(item.id) ? Result.succeed(item) : decoded(schema, item, [list, index]),
    ),
  );
};

export const workerCanvasSave = ({ canvasShapes, canvasFrames }: Canvas, body: unknown) =>
  Result.flatMap(decoded(CanvasSave, recordOf(body)), (save) => {
    const [ink, frames, inkList, frameList] =
      "ink" in save
        ? ([save.ink, save.frames, "ink", "frames"] as const)
        : ([save.upsertShapes, save.upsertFrames, "upsertShapes", "upsertFrames"] as const);
    const changes = "ink" in save ? null : save;
    return Result.all({
      changes: Result.succeed(changes),
      shapes: savedItems(CanvasShape, ink.map(seeded), canvasShapes, inkList),
      frames: savedItems(CanvasFrame, frames, canvasFrames, frameList),
    });
  });

const DrawingRequest = Schema.Struct({ ...CanvasDrawRequest.fields, ids: Schema.optionalKey(SavedIds) });

export const workerDrawing = (body: unknown) => {
  // why: `mode` is what the Worker's own MCP tool used to take.
  const { mode, ...rest } = recordOf(body);
  const request = { action: mode === "clear" ? "clear" : "add", ...rest };
  const drawing = decoded(DrawingRequest, request);
  return Result.map(drawing, (found) => ({ ...found, replaces: mode === "replace" }));
};

export const newShapes = (
  current: Canvas["canvasShapes"],
  inputs: MutateCanvasRequest["upsertShapes"],
  caller: Caller,
) => withIds(inputs ?? [], current, "sh-").map(({ input, id }) => toShape(input, id, caller));

export const newFrames = (current: Canvas["canvasFrames"], inputs: MutateCanvasRequest["upsertFrames"]) =>
  withIds(inputs ?? [], current, "fr-").map(({ input, id }) => ({ ...input, id }));

export const newPrimitives = (
  current: readonly AgentPrimitive[],
  inputs: (typeof CanvasDrawRequest.Type)["primitives"],
  caller: Caller,
) => withIds(inputs ?? [], current, "p").map(({ input, id }) => agentPrimitive(input, id, caller));

const KNOWN_KINDS: ReadonlySet<string> = new Set(["stroke", "text", ...ROUGH_KINDS]);

export const strayPatchProblem = (shape: CanvasShape, patch: ShapePatch): string | null => {
  const stray = KNOWN_KINDS.has(shape.kind) ? strayPatchKeys(shape, patch) : [];
  return stray.length === 0 ? null : strayPatchMessage(shape, stray);
};

const identified = (items: readonly unknown[] = [], prefix: string) => {
  const objects = items
    .filter(Predicate.isObject)
    .map(({ id, ...item }) => (Predicate.isString(id) ? { ...item, id } : item));
  return withIds<{ readonly id?: string }>(objects, [], prefix).map(({ input, id }) => ({ ...input, id }));
};

// why: Boards saved before their items were checked can hold nulls and items without an id or a seed.
export const readableCanvas = (board: {
  readonly canvasShapes?: readonly unknown[];
  readonly canvasFrames?: readonly unknown[];
  readonly agentPrimitives?: readonly unknown[];
}) => ({
  canvasShapes: identified(board.canvasShapes, "sh-").map(seeded),
  canvasFrames: identified(board.canvasFrames, "fr-"),
  agentPrimitives: identified(board.agentPrimitives, "p"),
});

const isBoundTo = (shape: CanvasShape, targets: ReadonlySet<string>): boolean => {
  if (!("startBinding" in shape || "endBinding" in shape)) return false;
  const bindings: ReadonlyArray<ArrowBinding | undefined> = [shape.startBinding, shape.endBinding];
  return bindings.some((binding) => binding !== undefined && targets.has(`${binding.targetKind}:${binding.targetId}`));
};

// why: the shared layout reads every field, so it skips odd saved items and leaves arrows on them where they are.
export const settledShapes = (
  cards: ReadonlyArray<Pick<CardRecord, "id" | "frame">>,
  { canvasFrames, canvasShapes }: Canvas,
): readonly CanvasShape[] => {
  const odd = new Set([
    ...canvasFrames.filter((frame) => !isFrame(frame)).map(({ id }) => `frame:${id}`),
    ...canvasShapes.filter((shape) => !isShape(shape)).map(({ id }) => `shape:${id}`),
  ]);
  const ink = canvasShapes.filter((shape) => !odd.has(`shape:${shape.id}`) && !isBoundTo(shape, odd));
  const settled = new Map(settleInk({ cards, frames: canvasFrames, ink }).map((shape) => [shape.id, shape]));
  return canvasShapes.map((shape) => settled.get(shape.id) ?? shape);
};
