import type { ISql } from "postgres";
import type { InstanceId } from "../../domain/board-ids.ts";
import type { Scene } from "../../domain/placement.ts";
import { decodeBoardFile, type BoardFile, type HistoryDelta, type StoredCard } from "./records.ts";
import { insertBatched, textKey } from "./row-values.ts";
import { writeVersionOf } from "./card-version.ts";
import { markRowOf } from "./mark-rows.ts";

export const writeBoardRecords = async (tx: ISql, key: string, board: BoardFile) => {
  await tx`delete from draugh_cards where board=${key}`;
  await tx`delete from draugh_edges where board=${key}`;
  await tx`delete from draugh_marks where board=${key}`;
  await tx`delete from draugh_canvas_shapes where board=${key}`;
  await tx`delete from draugh_canvas_frames where board=${key}`;
  await tx`delete from draugh_agent_primitives where board=${key}`;

  await insertBatched(
    tx,
    "draugh_cards",
    board.cards.map((card) => ({
      board: key,
      id: card.id,
      base_version: card.baseVersion,
      data: JSON.stringify(card),
    })),
  );
  await insertBatched(
    tx,
    "draugh_edges",
    board.edges.map((edge, ord) => ({
      board: key,
      from_card: edge.from,
      to_card: edge.to,
      ord,
      data: JSON.stringify(edge),
    })),
  );
  await insertBatched(
    tx,
    "draugh_marks",
    board.marks.map((mark) => markRowOf(key, mark)),
  );
  for (const [table, items] of [
    ["draugh_canvas_shapes", board.canvasShapes],
    ["draugh_canvas_frames", board.canvasFrames],
    ["draugh_agent_primitives", board.agentPrimitives],
  ] as const) {
    await insertBatched(
      tx,
      table,
      (items ?? []).map((item, ord) => ({
        board: key,
        id: textKey(item.id),
        ord,
        data: JSON.stringify(item),
      })),
    );
  }
};

interface AtomicBoardRow {
  readonly head: string | null;
  readonly state: string | null;
}

interface LoadedBoard {
  readonly head: string | null;
  readonly board: BoardFile;
}

const assembleBoardStateSql = (db: ISql) => db`
  concat('{"seq":', b.seq,
  ',"palette":', to_json(b.palette)::text,
  ',"markCounter":', b.mark_counter,
  ',"cards":[', coalesce((select string_agg(data, ',' order by ord) from draugh_cards where board = b.board), ''),
  '],"edges":[', coalesce((select string_agg(data, ',' order by ord) from draugh_edges where board = b.board), ''),
  '],"marks":[', coalesce((select string_agg(data, ',' order by ord) from draugh_marks where board = b.board), ''),
  '],"canvasShapes":[', coalesce((select string_agg(data, ',' order by ord) from draugh_canvas_shapes where board = b.board), ''),
  '],"canvasFrames":[', coalesce((select string_agg(data, ',' order by ord) from draugh_canvas_frames where board = b.board), ''),
  '],"agentPrimitives":[', coalesce((select string_agg(data, ',' order by ord) from draugh_agent_primitives where board = b.board), ''),
  ']}')`;

export const readBoardAtomic = async (
  db: ISql,
  key: string,
  unchanged?: { readonly seq: number; readonly head: string | null },
): Promise<LoadedBoard | null> => {
  const seq = unchanged?.seq ?? null;
  const head = unchanged?.head ?? null;
  const [row] = await db<AtomicBoardRow[]>`
    select
      b.head,
      case when b.seq is distinct from ${seq} or b.head is distinct from ${head}
        then ${assembleBoardStateSql(db)}
      end as state
    from draugh_boards b
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  if (row.state === null) return null;
  return { head: row.head, board: decodeBoardFile(row.state) };
};

export const readScene = async (tx: ISql, key: string): Promise<Scene> => {
  const loaded = await readBoardAtomic(tx, key);
  if (!loaded) throw new Error("Board deleted");
  return { canvasShapes: [], canvasFrames: [], agentPrimitives: [], ...loaded.board };
};

interface Revision {
  readonly sha: string;
  readonly author: InstanceId | null;
  readonly message: string;
  readonly at: string;
  readonly card?: StoredCard | undefined;
}

export const saveRevision = async (
  tx: ISql,
  key: string,
  { sha, author, message, at, card }: Revision,
  data: { readonly state: BoardFile | "current" } | { readonly delta: HistoryDelta },
) => {
  const state =
    "delta" in data
      ? null
      : data.state === "current"
        ? tx`(select ${assembleBoardStateSql(tx)} from draugh_boards b where b.board=${key})`
        : JSON.stringify(data.state);
  const delta = "delta" in data ? JSON.stringify(data.delta) : null;
  const { id, kind, rev } = card ?? { id: null, kind: null, rev: null };
  await tx`insert into draugh_history(board,sha,is_keyframe,state,delta,author,message,at,card,kind,rev,version)
    values (${key},${sha},${"state" in data},${state},${delta},${author},${message},${at},${id},${kind},${rev},${writeVersionOf(card)})`;
};

export const saveRestoredCards = (tx: ISql, key: string, sha: string, board: BoardFile) =>
  insertBatched(
    tx,
    "draugh_restored_cards",
    board.cards
      .filter((card) => card.seq === board.seq)
      .map((card) => ({
        board: key,
        sha,
        card: card.id,
        kind: card.kind,
        rev: card.rev,
        version: writeVersionOf(card),
      })),
  );
