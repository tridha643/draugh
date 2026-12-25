import type { ISql } from "postgres";
import type { InstanceId } from "../../domain/board-ids.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";
import { decodeReplayedCards, type IdempotencyFile, type ReplayedCards, type StoredCard } from "./records.ts";
import { textKey, insertBatched } from "./row-values.ts";

export const writeIdempotencyEntries = async (tx: ISql, key: string, retries: IdempotencyFile) => {
  const entries = Object.entries(retries).slice(-MAX_IDEMPOTENCY_ENTRIES);
  const rows = entries.flatMap(([slot, entry]) => {
    const sep = slot.indexOf("\u0000");
    if (sep < 0) return [];
    return [
      {
        board: key,
        author: slot.slice(0, sep),
        key: textKey(slot.slice(sep + 1)),
        fingerprint: entry.fingerprint,
        sha: entry.sha,
        card: JSON.stringify(entry.card),
      },
    ];
  });
  await insertBatched(tx, "draugh_idempotency", rows);
};

interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly cards: ReplayedCards;
}

export const findIdempotencyEntry = async (
  tx: ISql,
  key: string,
  author: InstanceId,
  idempotencyKey: string,
): Promise<IdempotencyRecord | null> => {
  const [row] = await tx<{ fingerprint: string; card: string }[]>`
    select fingerprint, card from draugh_idempotency
    where board=${key} and author=${author} and key=${textKey(idempotencyKey)}`;
  return row ? { fingerprint: row.fingerprint, cards: decodeReplayedCards(row.card) } : null;
};

export const saveIdempotencyEntry = async (
  tx: ISql,
  key: string,
  author: InstanceId,
  idempotencyKey: string,
  entry: { readonly fingerprint: string; readonly sha: string; readonly cards: ReadonlyArray<StoredCard> },
) => {
  await tx`
    insert into draugh_idempotency(board, author, key, fingerprint, sha, card)
    values (${key}, ${author}, ${textKey(idempotencyKey)}, ${entry.fingerprint}, ${entry.sha}, ${JSON.stringify(entry.cards)})
    on conflict (board, author, key) do update set
      ordinal = default,
      fingerprint = excluded.fingerprint,
      sha = excluded.sha,
      card = excluded.card`;
  await tx`
    delete from draugh_idempotency
    where board=${key}
      and ordinal < (
        select ordinal from draugh_idempotency
        where board=${key}
        order by ordinal desc
        offset ${MAX_IDEMPOTENCY_ENTRIES - 1}
        limit 1
      )`;
};
