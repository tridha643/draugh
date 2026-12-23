import { createHash } from "node:crypto";
import type { InstanceId } from "../../domain/board-ids.ts";
import { ConflictError } from "../../ports/errors.ts";
import { writeVersionOf } from "./card-version.ts";
import { readCardRow } from "./card-rows.ts";
import { Refusal, type Mutation, type Replay } from "./history.ts";
import { findIdempotencyEntry } from "./idempotency-rows.ts";
import { loadCard, type ReplayedCards } from "./records.ts";

export const withReplayedCards = async <A, B>(
  m: Mutation,
  author: InstanceId,
  idempotencyKey: string,
  payload: unknown,
  load: (cards: ReplayedCards) => Promise<B>,
  fresh: (replay: Replay) => Promise<A>,
) => {
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const prior = await findIdempotencyEntry(m.tx, m.key, author, idempotencyKey);
  if (!prior) return fresh({ idempotencyKey, fingerprint, written: [] });
  if (prior.fingerprint !== fingerprint) {
    const current = await readCardRow(m.tx, m.key, prior.cards[0].id);
    return new Refusal(
      new ConflictError({
        message: "Idempotency-Key reused with a different payload",
        currentBaseVersion: writeVersionOf(current),
      }),
    );
  }
  return load(prior.cards);
};

export const withReplay = <A>(
  m: Mutation,
  author: InstanceId,
  idempotencyKey: string,
  payload: unknown,
  fresh: (replay: Replay) => Promise<A>,
) => withReplayedCards(m, author, idempotencyKey, payload, ([card]) => loadCard(m.tx, m.key, card), fresh);
