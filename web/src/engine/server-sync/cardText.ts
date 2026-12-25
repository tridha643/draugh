import type { Card } from "../../types";
import { isObj } from "../loose";
import { cardApiPath } from "./cardUrls";
import { createIdempotencyKey } from "./deskRequest";
import type { WriteOutbox } from "./writeOutbox";

export interface CardTextChange {
  readonly id: string;
  readonly rev: number;
  readonly baseVersion: string;
  readonly oldText: string;
  readonly newText: string;
}

function versionOf(result: unknown, id: string) {
  if (!isObj(result) || result.id !== id || result.kind !== "html") return null;
  const { rev, baseVersion } = result;
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || typeof baseVersion !== "string" || !baseVersion) return null;
  return { id, rev, baseVersion };
}

export async function readCardText(outbox: WriteOutbox, card: Card) {
  const raw = await outbox.send(cardApiPath(card.id) + "?raw=1", "GET");
  const version = versionOf(raw, card.id);
  if (version?.rev !== card.rev || !isObj(raw) || raw.truncated !== false || typeof raw.content !== "string") return null;
  return { version, content: raw.content };
}

export async function writeCardText(outbox: WriteOutbox, change: CardTextChange) {
  const { id, baseVersion, oldText, newText } = change;
  const result = await outbox.send(cardApiPath(id), "PUT", { kind: "html", content: { oldText, newText } }, {
    "If-Match": baseVersion, "Idempotency-Key": createIdempotencyKey(),
  });
  const saved = versionOf(result, id);
  if (!saved || saved.rev <= change.rev || saved.baseVersion === baseVersion) return null;
  return { ...saved, oldText: newText, newText: oldText };
}
