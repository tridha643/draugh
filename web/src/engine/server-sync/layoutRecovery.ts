import { isObj } from "../loose";
import { boardPath, cardApiPath } from "./cardUrls";
import { requestJson } from "./deskRequest";
import type { DeskClient } from "./deskClient";
import type { LayoutNotice } from "./layoutJournal";
import { toCanvasFrame, toInkShape } from "./inkDecode";
import { isFiniteNumber } from "./wireFields";

type RecordToRecover = Exclude<LayoutNotice, null | string>;
type CardPatch = [string, { frame?: object; zIndex: number }];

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

function canvasPatch(value: unknown): boolean {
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

async function retryLayoutWrite(client: DeskClient, card: string | null, patch: object, seq: number): Promise<boolean> {
  if (!client.layout.guard || client.layout.pending || client.readonly || !client.online) return false;
  const path = card === null ? "/v1/board/canvas" : `${cardApiPath(card)}/frame`;
  const reply = await requestJson(`${client.base}${boardPath(path, client.board)}`, path, {
    method: card === null ? "PUT" : "PATCH",
    body: JSON.stringify({ ...patch, layoutGuard: { ...client.layout.guard, seq } }),
  });
  return isObj(reply) && reply.seq === seq + 1;
}

async function retry(client: DeskClient, { key, raw }: RecordToRecover): Promise<boolean> {
  const data = readLayout(raw);
  if (!data) return false;
  for (let card = data.cards.shift(); card; card = data.cards.shift()) {
    const [id, { frame, zIndex }] = card;
    if (!await retryLayoutWrite(client, id, { ...frame, zIndex }, data.seq)) return false;
    if (sessionStorage.getItem(key) !== raw) return false;
    data.seq++;
    raw = JSON.stringify(data);
    sessionStorage.setItem(key, raw);
  }
  if (isObj(data.canvas) && !await retryLayoutWrite(client, null, data.canvas, data.seq)) return false;
  return sessionStorage.getItem(key) === raw;
}

export async function resolveLayout(client: DeskClient, record: RecordToRecover, action: "retry" | "discard"): Promise<boolean> {
  const { layout } = client;
  if (layout.snapshot() !== record) return false;
  try {
    if (sessionStorage.getItem(record.key) !== record.raw) return false;
    if (action === "retry" && !await retry(client, record)) return false;
    sessionStorage.removeItem(record.key);
    return true;
  } catch {
    return false;
  } finally {
    layout.findRecovery();
  }
}
