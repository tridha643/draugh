import type { Board, Frame } from "../../types";
import { sameFrame } from "./cardEquality";
import { sameCanvasFrame, sameInkShape } from "./inkEquality";
import { sameList } from "./valueEquality";
import { isObj } from "../loose";
import { toCanvasFrame, toInkShape } from "./inkDecode";
import { isFiniteNumber, toArray } from "./wireFields";

type CardPatch = [string, { frame?: Frame; zIndex: number }];

function cardPatch(item: unknown): item is CardPatch {
  if (!Array.isArray(item) || item.length !== 2) return false;
  const [id, patch] = item;
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || !isObj(patch) || !Number.isSafeInteger(patch.zIndex)) return false;
  return validFrame(patch.frame);
}

function validFrame(frame: unknown): boolean {
  if (frame === undefined) return true;
  if (!isObj(frame) || ![frame.x, frame.y, frame.w, frame.h].every(isFiniteNumber)) return false;
  return Object.keys(frame).every((key) => ["x", "y", "w", "h", "heightMode"].includes(key))
    && (frame.heightMode === undefined || frame.heightMode === "fixed" || frame.heightMode === "auto");
}

const ids = (items: unknown) => Array.isArray(items) && items.every((id) => typeof id === "string" && id.length > 0);

function validLists(value: Record<string, unknown>): boolean {
  return ids(value.deleteShapeIds) && ids(value.deleteFrameIds) && (value.order === undefined || ids(value.order));
}

interface CanvasPatch {
  upsertShapes: unknown[];
  upsertFrames: unknown[];
  deleteShapeIds: string[];
  deleteFrameIds: string[];
  order?: string[];
}

function canvasPatch(value: unknown): value is CanvasPatch {
  if (!isObj(value) || !Array.isArray(value.upsertShapes) || !Array.isArray(value.upsertFrames)) return false;
  return value.upsertShapes.every(toInkShape) && value.upsertFrames.every(toCanvasFrame) && validLists(value)
    && Object.keys(value).every((key) => ["upsertShapes", "upsertFrames", "deleteShapeIds", "deleteFrameIds", "order"].includes(key));
}

export function readLayout(raw: string) {
  try {
    const data: unknown = JSON.parse(raw);
    if (!isObj(data) || typeof data.seq !== "number" || !Number.isSafeInteger(data.seq) || data.seq < 0) return null;
    if (!Array.isArray(data.cards) || !data.cards.every(cardPatch)) return null;
    if (data.canvas !== null && !canvasPatch(data.canvas)) return null;
    return { seq: data.seq, cards: data.cards, canvas: data.canvas };
  } catch {
    return null;
  }
}

function matchesItems<T extends { id: string }>(
  items: readonly T[],
  upserts: unknown[],
  deletes: string[],
  decode: (item: unknown) => T | null,
  same: (a: T, b: T) => boolean,
): boolean {
  const byId = new Map(items.map((item) => [item.id, item]));
  return deletes.every((id) => !byId.has(id)) && upserts.every((patch) => {
    const expected = decode(patch);
    const saved = expected && byId.get(expected.id);
    return !!saved && same(saved, expected);
  });
}

function matchesCanvas({ ink, frames }: Board, patch: CanvasPatch): boolean {
  return matchesItems(ink, patch.upsertShapes, patch.deleteShapeIds, toInkShape, sameInkShape)
    && matchesItems(frames, patch.upsertFrames, patch.deleteFrameIds, toCanvasFrame, sameCanvasFrame)
    && (!patch.order || sameList(patch.order, [...frames, ...ink].map((item) => item.id), Object.is));
}

function stackingValues(cards: unknown) {
  // why: Card.order is a rank, so compare the actual stacking values from the wire.
  const stack = new Map<string, unknown>();
  for (const card of toArray(cards)) {
    if (isObj(card) && typeof card.id === "string") stack.set(card.id, isObj(card.frame) ? card.frame.zIndex : card.zIndex);
  }
  return stack;
}

export function matchesLayout(raw: string, board: Board, payload: unknown): boolean {
  const data = readLayout(raw);
  if (!data || !isObj(payload) || board.seq <= data.seq) return false;
  const stack = stackingValues(payload.cards);
  const frames = new Map(board.cards.map((card) => [card.id, card.frame]));
  return data.cards.every(([id, { frame, zIndex }]) => {
    const saved = frames.get(id);
    if (!saved || stack.get(id) !== zIndex) return false;
    return !frame || sameFrame(saved, { heightMode: "fixed", ...frame });
  }) && (!data.canvas || matchesCanvas(board, data.canvas));
}
