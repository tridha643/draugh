import { createHash } from "node:crypto";
import { Effect, Layer, Result, Schema } from "effect";
import type { ISql, Sql } from "postgres";
import type { CardRevision } from "../../domain/api.ts";
import { markTargetRef, sceneHasTarget } from "../../domain/mark-targets.ts";
import { MarkRecord, type MarkTarget } from "../../domain/mark-record.ts";
import type { Palette } from "../../domain/board.ts";
import { parseTraceContent, type TraceStep } from "../../domain/trace.ts";
import type { BoardSnapshotSummary } from "../../domain/views.ts";
import { type BadRequestError, ConflictError, type InternalError, NotFoundError } from "../../ports/errors.ts";
import { BoardStore, type BoardStoreShape, type Submission } from "../../ports/board-store.ts";
import { resolveSubmittedMarks } from "../../ports/review.ts";
import { frameWrites } from "./card-frames.ts";
import { cardWrites } from "./cards.ts";
import { syncCanvasChanges } from "./canvas.ts";
import { boardKey, runDatabaseCall } from "./database.ts";
import { contentAt, makeMutate, restoreBoard, Refusal } from "./history.ts";
import { saveHex } from "./hex.ts";
import { initializeBoard } from "./import.ts";
import {
  findMarkRetry,
  readMarkChecked,
  readMarkRow,
  readPickedMarks,
  stampSubmittedMarks,
  upsertMarkRow,
} from "./mark-rows.ts";
import { readScene } from "./tables.ts";
import { readCardChecked, readCardRow } from "./card-rows.ts";
import { boardReservations } from "./reservations.ts";
import { makeSnapshotReader } from "./snapshot-reader.ts";

const decodeMarks = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(MarkRecord)));
const decodeMarkId = Schema.decodeSync(MarkRecord.fields.id);

const missingTarget = async (tx: ISql, key: string, target: MarkTarget) => {
  const ref = markTargetRef(target);
  if (!ref) return;
  const present =
    target.cardId !== null ? await readCardRow(tx, key, target.cardId) : sceneHasTarget(await readScene(tx, key), ref);
  if (!present) return new Refusal(new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` }));
};

const submissionIdentity = (request: Parameters<BoardStoreShape["submitMarks"]>[3], author: string) => {
  // why: a Hex capture has one identity across human sessions. Instance IDs always contain @.
  const owner = request.hex ? "hex" : author;
  const token = request.idempotencyKey;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([request.hex ?? request.markIds, request.message]))
    .digest("hex");
  return { owner, token, fingerprint };
};

const priorSubmission = async (
  tx: ISql,
  key: string,
  owner: string,
  token: string | undefined,
  fingerprint: string,
) => {
  if (token === undefined) return;
  const [prior] = await tx<
    { seq: string; submitted: string; ids: string[]; fingerprint: string }[]
  >`select seq,submitted,ids,fingerprint from draugh_submissions where board=${key} and author=${owner} and token=${token}`;
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      return new Refusal(
        new ConflictError({
          message: "Idempotency-Key reused with a different payload",
          currentBaseVersion: null,
        }),
      );
    return {
      seq: Number(prior.seq),
      submittedAt: prior.submitted,
      markIds: prior.ids.map((id) => decodeMarkId(id)),
      replayed: true as const,
    };
  }
};

const openBoard = (sql: Sql, key: string, closed?: AbortSignal): BoardStoreShape => {
  // why: call with the row locked, or a write that outlives its Board lands in a new Board with the same ID.
  const requireOpen = () => {
    if (closed?.aborted) throw new Error("Board closed");
  };
  const mutate = makeMutate(sql, key, requireOpen);
  const { snapshot, snapshotMeta, getCard, getCards } = makeSnapshotReader(sql, key);
  let cachedTrace: { readonly hash: string; readonly steps: ReadonlyArray<TraceStep> } | undefined;
  const readTraceRow = async (db: ISql) => {
    if (db !== sql) {
      const [row] = await db<{ trace: string }[]>`select trace from draugh_boards where board=${key} for update`;
      if (!row) throw new Error("Board deleted");
      return parseTraceContent(row.trace).steps;
    }
    const prior = cachedTrace;
    const priorHash = prior?.hash ?? null;
    const [row] = await sql<
      { trace: string | null; hash: string }[]
    >`select trace,hash from (select case when trace_hash is distinct from ${priorHash} then trace end as trace,trace_hash as hash from draugh_boards where board=${key}) t`;
    if (!row) throw new Error("Board deleted");
    if (row.trace === null && prior !== undefined) return prior.steps;
    const steps = parseTraceContent(row.trace ?? "[]").steps;
    cachedTrace = { hash: row.hash, steps };
    return steps;
  };
  return {
    snapshot,
    snapshotMeta,
    getCard,
    getCards,
    ...cardWrites(mutate),
    ...boardReservations(sql, key, requireOpen),
    ...frameWrites(mutate),
    contentAt: (id, sha) =>
      runDatabaseCall(async () => {
        const card = await readCardChecked(sql, key, id);
        return card ? contentAt(sql, key, card, sha) : null;
      }),
    history: (id, limit) =>
      runDatabaseCall(async () => {
        const card = await readCardChecked(sql, key, id);
        if (!card) return null;
        return await sql<CardRevision[]>`
          select sha,rev,'v'||rev as label,version as "baseVersion",author,message,at from draugh_card_revisions
          where board=${key} and card=${id} and kind in ${sql(card.kind === "json" ? ["json", "x-post"] : [card.kind])}
            and author is not null order by ordinal desc limit ${limit}`;
      }),
    boardHistory: (limit) =>
      runDatabaseCall(
        async () =>
          await sql<BoardSnapshotSummary[]>`
        select sha,left(sha,7) as "shortSha",message,author,at,sha=head as "isHead",card from draugh_history join draugh_boards using(board)
        where board=${key} and author is not null order by ordinal desc limit ${limit}`,
      ),
    restoreBoard: (target, author, eventOf) => mutate((m) => restoreBoard(m, target, author), eventOf),
    readMarks: () =>
      runDatabaseCall(async () => {
        const [row] = await sql<{ marks: string }[]>`
          select '[' || coalesce((select string_agg(data, ',' order by ord) from draugh_marks where board=b.board), '') || ']' as marks
          from draugh_boards b where board=${key}`;
        if (!row) throw new Error("Board deleted");
        return decodeMarks(row.marks);
      }),
    getMark: (id) => runDatabaseCall(() => readMarkChecked(sql, key, id)),
    nextMarkId: () =>
      mutate(async ({ markCounter, tx }) => {
        const next = markCounter + 1;
        await tx`update draugh_boards set mark_counter=${next} where board=${key}`;
        return decodeMarkId(`m${next}`);
      }),
    createMark: (mark, eventOf) =>
      mutate(async ({ markCounter, seq, tx, commit }) => {
        const prior = await findMarkRetry(tx, key, mark.author, mark.idempotencyKey);
        if (prior) return { mark: prior, replayed: true };
        const missing = await missingTarget(tx, key, mark.target);
        if (missing) return missing;
        const nextCounter = markCounter + 1;
        const saved = { ...mark, id: decodeMarkId(`m${nextCounter}`), seq };
        await upsertMarkRow(tx, key, saved);
        await commit({ upsertMarks: [saved] }, `mark ${saved.id}`, mark.author, { markCounter: nextCounter });
        return { mark: saved, replayed: false };
      }, eventOf),
    seedMark: (mark, eventOf) =>
      mutate(async ({ seq, tx, commit }) => {
        const saved = { ...mark, seq };
        await upsertMarkRow(tx, key, saved);
        await commit({ upsertMarks: [saved] }, `mark ${mark.id}`, mark.author);
        return saved;
      }, eventOf),
    updateMark: (id, change, eventOf) =>
      mutate(async ({ seq, tx, commit }) => {
        const latest = await readMarkRow(tx, key, id);
        if (!latest) return null;
        const next = change(latest);
        if (next === latest) return { mark: latest, changed: false };
        if (next.target !== latest.target) {
          const missing = await missingTarget(tx, key, next.target);
          if (missing) return missing;
        }
        const mark = { ...next, seq };
        await upsertMarkRow(tx, key, mark);
        await commit({ upsertMarks: [mark] }, `mark ${id}`, mark.author);
        return { mark, changed: true };
      }, eventOf),
    submitMarks: (picked, submittedAt, author, request, eventOf) =>
      mutate<Submission, BadRequestError | ConflictError | NotFoundError>(async (m) => {
        const { currentSeq, seq, commit, tx } = m;
        const { hex } = request;
        const { owner, token, fingerprint } = submissionIdentity(request, author);
        const prior = await priorSubmission(tx, key, owner, token, fingerprint);
        if (prior) return prior;
        const marks = hex
          ? await saveHex(m, hex, author, submittedAt)
          : resolveSubmittedMarks(await readPickedMarks(tx, key, picked), request.markIds);
        if (!Array.isArray(marks)) return new Refusal(marks);
        const ids = marks.map((mark) => mark.id);
        if (!ids.length && !request.message?.trim())
          return { seq: currentSeq, submittedAt, markIds: ids, replayed: true };
        if (token !== undefined)
          await tx`insert into draugh_submissions(board,author,token,fingerprint,seq,submitted,ids) values(${key},${owner},${token},${fingerprint},${seq},${submittedAt},${ids}::text[])`;
        if (!hex) {
          await stampSubmittedMarks(tx, key, marks, submittedAt);
          await commit({ submitMarks: { ids, submittedAt } }, `submit review (${ids.length})`, author);
        }
        return { seq, submittedAt, markIds: ids, marks, replayed: false };
      }, eventOf),
    setPalette: (palette, author, eventOf) =>
      mutate(async ({ commit, seq }) => {
        await commit({ palette }, `palette ${palette}`, author);
        return seq;
      }, eventOf),
    updateCanvas: (change, message, author, eventOf) =>
      mutate(async ({ tx, commit, seq, currentSeq }) => {
        const latest = await readScene(tx, key);
        const edit = await Effect.runPromise(Effect.result(change(latest, currentSeq)));
        if (Result.isFailure(edit)) return new Refusal(edit.failure);
        const delta = await syncCanvasChanges(tx, key, seq, edit.success);
        await commit(delta, message, author);
        return { ...edit.success, seq };
      }, eventOf),
    setHumanCanvas: (canvasShapes, canvasFrames, author, eventOf) =>
      mutate(async ({ tx, commit, seq }) => {
        const delta = await syncCanvasChanges(tx, key, seq, { canvasShapes, canvasFrames });
        await commit(delta, "canvas", author);
        return seq;
      }, eventOf),
    readTrace: () => runDatabaseCall(() => readTraceRow(sql)),
    updateTrace: (update) =>
      runDatabaseCall(async () => {
        const result = await sql.begin(async (tx) => {
          const trace = await readTraceRow(tx);
          requireOpen();
          const next = update(trace);
          const json = JSON.stringify(next);
          const hash = createHash("md5").update(json).digest("hex");
          await tx`update draugh_boards set trace=${json},trace_hash=${hash} where board=${key}`;
          return { next, hash };
        });
        cachedTrace = { hash: result.hash, steps: result.next };
        return result.next;
      }),
  };
};

export const makeBoardStore = (sql: Sql, dir: string, palette: Palette = "night", closed?: AbortSignal) =>
  runDatabaseCall(async () => {
    const key = boardKey(dir);
    await initializeBoard(sql, key, dir, palette);
    return openBoard(sql, key, closed);
  });

export const BoardStoreLayer = (sql: Sql, dir: string): Layer.Layer<BoardStore, InternalError> =>
  Layer.effect(BoardStore, makeBoardStore(sql, dir));
