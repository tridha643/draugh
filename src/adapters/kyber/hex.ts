import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import { CardId, MarkId, type InstanceId } from "../../domain/board-ids.ts";
import { NOTE_BOX } from "../../domain/board-values.ts";
import type { HexEvidence } from "../../domain/hex.ts";
import type { MarkRecord } from "../../domain/mark-record.ts";
import { autoCardOrigin, placementObstacles } from "../../domain/placement.ts";
import { resolveFrame } from "../../domain/sizing.ts";
import { upsertCardRow } from "./card-rows.ts";
import { createRevision } from "./cards.ts";
import type { Mutation } from "./history.ts";
import { upsertMarkRow } from "./mark-rows.ts";
import { saveBody } from "./records.ts";
import { readScene } from "./tables.ts";

export const saveHex = async (m: Mutation, hex: HexEvidence, author: InstanceId, submittedAt: string) => {
  const { tx, key, seq } = m;
  const id = Schema.decodeSync(CardId)(`hex-${randomUUID()}`);
  const content = JSON.stringify({ url: hex.url, alt: "Hex annotation" });
  const size = resolveFrame("image", content, undefined);
  const obstacles = placementObstacles(await readScene(tx, key));
  const frame = { ...size, ...autoCardOrigin(obstacles, null, size) };
  const message = "Hex annotation";
  const card = await createRevision(m, {
    id,
    author,
    kind: "image",
    title: message,
    content,
    frame,
    baseVersion: null,
    edges: undefined,
    message,
    idempotencyKey: id,
  });
  await saveBody(tx, key, card.baseVersion, content);
  await upsertCardRow(tx, key, card);
  const { x, y, w, h } = frame;
  const marks = hex.notes.map((text, i): MarkRecord => ({
    id: Schema.decodeSync(MarkId)(`m${m.markCounter + i + 1}`),
    seq,
    author,
    authorKind: "human",
    text,
    status: "open",
    target: { cardId: id, x, y, w, h },
    cardRev: card.rev,
    anchor: { x: x + w + 32, y: y + i * (NOTE_BOX.h + 32) },
    strokes: [],
    shapes: [],
    replies: [],
    createdAt: submittedAt,
    submittedAt,
    resolvedAt: null,
  }));
  for (const mark of marks) await upsertMarkRow(tx, key, mark);
  await m.commit({ upsertCards: [card], upsertMarks: marks }, message, author, {
    markCounter: m.markCounter + marks.length,
    revision: { card },
  });
  return marks;
};
