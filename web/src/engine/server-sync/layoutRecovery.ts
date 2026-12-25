import { isObj } from "../loose";
import { boardPath, cardApiPath } from "./cardUrls";
import { requestJson } from "./deskRequest";
import type { DeskClient } from "./deskClient";
import type { LayoutNotice } from "./layoutJournal";
import { readLayout } from "./layoutRecord";

type RecordToRecover = Exclude<LayoutNotice, null | string>;

async function retryLayoutWrite(client: DeskClient, card: string | null, patch: object, seq: number): Promise<boolean> {
  if (!client.layout.guard || client.layout.pending || client.readonly || !client.online) return false;
  const path = card === null ? "/v1/board/canvas" : `${cardApiPath(card)}/frame`;
  const reply = await requestJson(`${client.base}${boardPath(path, client.board)}`, path, {
    method: card === null ? "PUT" : "PATCH",
    body: JSON.stringify({ ...patch, layoutGuard: { ...client.layout.guard, seq } }),
  });
  return !client.readonly && isObj(reply) && reply.seq === seq + 1;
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
