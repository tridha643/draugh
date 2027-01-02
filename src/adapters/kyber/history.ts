import { randomBytes } from "node:crypto";
import { Effect } from "effect";
import type { DeskEvent } from "../../domain/api.ts";
import type { MutationEvent } from "../../ports/board-store.ts";
import type { InternalError } from "../../ports/errors.ts";
import type { ISql, Sql } from "postgres";
import type { InstanceId } from "../../domain/board-ids.ts";
import type { Palette } from "../../domain/board.ts";
import { detachRemovedTargets } from "../../domain/mark-targets.ts";
import {
  applyHistoryDelta,
  decodeBoardFile,
  decodeHistoryDelta,
  decodePalette,
  KEYFRAME_INTERVAL,
  loadCard,
  loadCards,
  type BoardFile,
  type HistoryDelta,
  type StoredCard,
} from "./records.ts";
import { runDatabaseCall } from "./database.ts";
import { readBoardAtomic, saveRestoredCards, saveRevision, writeBoardRecords } from "./tables.ts";
import { readRevisionNumbers, readCardsByIds } from "./card-rows.ts";
import { saveIdempotencyEntry } from "./idempotency-rows.ts";
import { dropOrphanReservations } from "./reservations.ts";

export const isValidSha = (sha: string) => /^[0-9a-f]{7,40}$/.test(sha);

const replayFromKeyframe = async (sql: ISql, key: string, targetOrdinal: string): Promise<BoardFile> => {
  const [kf] = await sql<
    { ordinal: string; state: string | null }[]
  >`select ordinal,state from draugh_history where board=${key} and is_keyframe and ordinal <= ${targetOrdinal} order by ordinal desc limit 1`;
  if (!kf || kf.state === null) throw new Error("Missing keyframe state");
  let board = decodeBoardFile(kf.state);
  const deltas = await sql<
    { delta: string | null }[]
  >`select delta from draugh_history where board=${key} and ordinal > ${kf.ordinal} and ordinal <= ${targetOrdinal} order by ordinal asc`;
  for (const row of deltas) {
    if (row.delta === null) throw new Error("Missing history delta");
    board = applyHistoryDelta(board, decodeHistoryDelta(row.delta));
  }
  return board;
};

const revisionAt = async (sql: ISql, key: string, sha: string) => {
  if (!isValidSha(sha)) return null;
  const matches = await sql<
    { sha: string; ordinal: string; is_keyframe: boolean; state: string | null }[]
  >`select sha,ordinal,is_keyframe,state from draugh_history where board=${key} and sha like ${sha + "%"} limit 2`;
  const target = matches[0];
  if (!target || matches.length !== 1) return null;
  if (!target.is_keyframe) return { board: await replayFromKeyframe(sql, key, target.ordinal), sha: target.sha };
  if (target.state === null) throw new Error("Missing keyframe state");
  return { board: decodeBoardFile(target.state), sha: target.sha };
};

export const contentAt = async (sql: ISql, key: string, current: StoredCard, sha: string) => {
  const snapshot = await revisionAt(sql, key, sha);
  const card = snapshot && snapshot.board.cards.find((c) => c.id === current.id);
  if (!card || card.kind !== current.kind) return null;
  return (await loadCard(sql, key, card)).content;
};

const detach = (before: BoardFile, after: BoardFile): BoardFile => {
  const freed = new Map(detachRemovedTargets(before, after, after.marks).map((m) => [m.id, { ...m, seq: after.seq }]));
  return { ...after, marks: after.marks.map((m) => freed.get(m.id) ?? m) };
};

export class Refusal<E> {
  readonly error: E;
  constructor(error: E) {
    this.error = error;
  }
}

export const isRefusal = <A, E>(value: A | Refusal<E>): value is Refusal<E> => value instanceof Refusal;

export interface Replay {
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly written: StoredCard[];
}

interface BoardRow {
  readonly head: string | null;
  readonly seq: string;
  readonly palette: string;
  readonly mark_counter: number;
  readonly commits_since_keyframe: number;
  readonly uncommitted_cards: ReadonlyArray<string>;
}

type DeltaChanges = Omit<HistoryDelta, "seq" | "markCounter">;

interface CommitOptions {
  readonly markCounter?: number;
  readonly revision?: { readonly card: StoredCard; readonly replay?: Replay };
}

const updateBoardHeader = async (
  tx: ISql,
  key: string,
  header: {
    readonly sha: string;
    readonly seq: number;
    readonly palette: Palette;
    readonly markCounter: number;
    readonly commitsSinceKeyframe: number;
  },
) => {
  await tx`
    update draugh_boards
    set head=${header.sha}, seq=${header.seq}, palette=${header.palette}, mark_counter=${header.markCounter},
        commits_since_keyframe=${header.commitsSinceKeyframe}, uncommitted_cards='{}'
    where board=${key}`;
};

const foldAutofit = async (
  tx: ISql,
  key: string,
  pending: readonly string[],
  delta: HistoryDelta,
): Promise<HistoryDelta> => {
  if (!pending.length) return delta;
  const ids = [...pending, ...(delta.upsertCards ?? []).map((card) => card.id)];
  return { ...delta, upsertCards: await readCardsByIds(tx, key, ids) };
};

export const lockBoard = async (tx: ISql, key: string) => {
  const [row] = await tx<BoardRow[]>`
    select head,seq,palette,mark_counter,commits_since_keyframe,uncommitted_cards
    from draugh_boards where board=${key} for update`;
  if (!row) throw new Error("Board deleted");
  const currentSeq = Number(row.seq);
  const seq = currentSeq + 1;
  const palette = decodePalette(row.palette);
  const markCounter = row.mark_counter;
  const uncommittedCards = row.uncommitted_cards;

  const commit = async (changes: DeltaChanges, message: string, author: InstanceId, opts: CommitOptions = {}) => {
    const sha = randomBytes(20).toString("hex");
    const counter = opts.markCounter ?? markCounter;
    const keyframe = row.head === null || row.commits_since_keyframe + 1 >= KEYFRAME_INTERVAL;
    await updateBoardHeader(tx, key, {
      sha,
      seq,
      palette: changes.palette ?? palette,
      markCounter: counter,
      commitsSinceKeyframe: keyframe ? 0 : row.commits_since_keyframe + 1,
    });
    const data = keyframe
      ? { state: "current" as const }
      : { delta: await foldAutofit(tx, key, uncommittedCards, { ...changes, seq, markCounter: counter }) };
    await saveRevision(
      tx,
      key,
      { sha, author, message, at: new Date().toISOString(), card: opts.revision?.card },
      data,
    );
    if (opts.revision?.replay) {
      const { replay, card } = opts.revision;
      replay.written.push(card);
      await saveIdempotencyEntry(tx, key, author, replay.idempotencyKey, {
        fingerprint: replay.fingerprint,
        sha,
        cards: replay.written,
      });
    }
  };

  return { tx, key, currentSeq, seq, markCounter, commit };
};
export type Mutation = Awaited<ReturnType<typeof lockBoard>>;

export const saveEvent = async ({ tx, key, seq }: Mutation, event: DeskEvent | null) => {
  if (event?.seq === seq)
    await tx`insert into draugh_events(board,seq,event) values(${key},${seq},${JSON.stringify(event)})`;
};

export const makeMutate =
  (sql: Sql, key: string, requireOpen: () => void) =>
  <A, E = never>(
    fn: (m: Mutation) => Promise<A | Refusal<E>>,
    eventOf?: MutationEvent<NoInfer<A>>,
  ): Effect.Effect<A, E | InternalError> =>
    runDatabaseCall(async () => {
      try {
        const result = await sql.begin(async (tx) => {
          const mutation = await lockBoard(tx, key);
          requireOpen();
          const value = await fn(mutation);
          if (isRefusal(value)) throw value;
          if (eventOf) await saveEvent(mutation, eventOf(value, mutation.seq));
          return { value };
        });
        return result.value;
      } catch (cause) {
        if (isRefusal<unknown, E>(cause)) return cause;
        throw cause;
      }
    }).pipe(Effect.flatMap((value) => (isRefusal(value) ? Effect.fail(value.error) : Effect.succeed(value))));

export type Mutate = ReturnType<typeof makeMutate>;

const restoredCards = async (
  tx: ISql,
  key: string,
  board: BoardFile,
  seq: number,
  cards: ReadonlyArray<StoredCard>,
) => {
  const nextRev = await readRevisionNumbers(
    tx,
    key,
    cards.map((card) => card.id),
  );
  const byId = new Map(board.cards.map((card) => [card.id, card]));
  return cards.map((card) => {
    const current = byId.get(card.id);
    if (current?.seq === card.seq) return card;
    return { ...card, seq, rev: nextRev(card.id, current, card.rev) };
  });
};

export const restoreBoard = async ({ tx, key, seq, markCounter }: Mutation, target: string, author: InstanceId) => {
  const prior = await revisionAt(tx, key, target);
  if (!prior) return null;
  await loadCards(tx, key, prior.board.cards);
  const current = await readBoardAtomic(tx, key);
  if (!current) throw new Error("Board deleted");
  const nextCards = await restoredCards(tx, key, current.board, seq, prior.board.cards);
  const next = detach(current.board, {
    ...prior.board,
    seq,
    cards: nextCards,
    canvasShapes: prior.board.canvasShapes ?? [],
    canvasFrames: prior.board.canvasFrames ?? [],
    agentPrimitives: prior.board.agentPrimitives ?? [],
    markCounter: Math.max(prior.board.markCounter, markCounter),
  });
  const sha = randomBytes(20).toString("hex");
  await writeBoardRecords(tx, key, next);
  await dropOrphanReservations(tx, key);
  await saveRevision(
    tx,
    key,
    {
      sha,
      author,
      message: `restore snapshot ${prior.sha.slice(0, 7)}`,
      at: new Date().toISOString(),
    },
    { state: next },
  );
  await saveRestoredCards(tx, key, sha, next);
  await updateBoardHeader(tx, key, {
    sha,
    seq,
    palette: next.palette,
    markCounter: next.markCounter,
    commitsSinceKeyframe: 0,
  });
  return { sha, seq, restoredFrom: prior.sha };
};
