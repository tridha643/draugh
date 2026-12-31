import type { Card } from "../../types";
import { isObj } from "../loose";
import { cardApiPath } from "./cardUrls";
import { createIdempotencyKey } from "./deskRequest";
import type { WriteOutbox } from "./writeOutbox";

export interface CardTextChange {
  readonly kind?: "html" | "md";
  readonly id: string;
  readonly rev: number;
  readonly baseVersion: string;
  readonly oldText: string;
  readonly newText: string;
}

function versionOf(result: unknown, id: string, kind: "md" | "html") {
  if (!isObj(result) || result.id !== id || result.kind !== kind) return null;
  const { rev, baseVersion } = result;
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || typeof baseVersion !== "string" || !baseVersion) return null;
  return { id, rev, baseVersion };
}

export async function readCardText(outbox: WriteOutbox, card: Card) {
  if (card.kind !== "html" && card.kind !== "md") return null;
  const raw = await outbox.send(cardApiPath(card.id) + "?raw=1", "GET");
  const version = versionOf(raw, card.id, card.kind);
  if (version?.rev !== card.rev || !isObj(raw) || raw.truncated !== false || typeof raw.content !== "string") return null;
  return { version, content: raw.content };
}

export async function writeCardText(outbox: WriteOutbox, change: CardTextChange) {
  const { id, baseVersion, oldText, newText, kind = "html" } = change;
  const content = kind === "md" ? newText : { oldText, newText };
  const result = await outbox.send(cardApiPath(id), "PUT", { kind, content }, {
    "If-Match": baseVersion, "Idempotency-Key": createIdempotencyKey(),
  });
  const saved = versionOf(result, id, kind);
  if (!saved || saved.rev <= change.rev || saved.baseVersion === baseVersion) return null;
  return { ...saved, kind, oldText: newText, newText: oldText };
}
