import { Effect } from "effect";
import type { BoardSummary } from "../domain/board.ts";
import type { BoardId, BoardRecord, WorkspaceRegistry } from "../domain/workspace.ts";
import type { InternalError, NotFoundError } from "../ports/errors.ts";
import { readBoardMeta, type BoardStoreShape } from "../ports/board-store.ts";
import type { BoardVersion, WorkspaceStoreShape } from "../ports/workspace.ts";

interface CachedBoardState {
  readonly seq: number;
  readonly head: string | null;
  readonly state: BoardSummary;
}

interface BoardStateReaderDeps {
  readonly readRegistry: () => WorkspaceRegistry;
  readonly openOrFetch: (
    id: BoardId,
  ) => Effect.Effect<{ readonly store: BoardStoreShape }, NotFoundError | InternalError>;
  readonly boardVersions: WorkspaceStoreShape["boardVersions"];
}

export const makeBoardStateReader = ({ readRegistry, openOrFetch, boardVersions }: BoardStateReaderDeps) => {
  const boardStates = new Map<BoardId, CachedBoardState>();

  const ignoreDeleted = <A>(boardId: BoardId, effect: Effect.Effect<ReadonlyArray<A>, NotFoundError | InternalError>) =>
    effect.pipe(
      Effect.catchIf(
        () => readRegistry().boards.every(({ id }) => id !== boardId),
        () => Effect.succeed([]),
      ),
    );

  const readOneBoard = (board: BoardRecord, expected?: BoardVersion) =>
    ignoreDeleted(
      board.id,
      openOrFetch(board.id).pipe(
        Effect.flatMap((open) => readBoardMeta(open.store)),
        Effect.map((state) => {
          const seq = expected?.seq ?? state.seq;
          const head = expected?.head ?? state.head;
          boardStates.set(board.id, { seq, head, state });
          return [{ board, state }];
        }),
      ),
    );

  const readBoardContents = (board: BoardRecord) =>
    ignoreDeleted(
      board.id,
      openOrFetch(board.id).pipe(
        Effect.flatMap((open) => open.store.snapshot()),
        Effect.map((state) => state.cards.map((card) => card.content)),
      ),
    );

  const readBoards = (records: ReadonlyArray<BoardRecord>) => {
    if (records.length === 0) return Effect.succeed([]);
    if (boardVersions === undefined) {
      return Effect.map(
        Effect.forEach(records, (board) => readOneBoard(board), { concurrency: "unbounded" }),
        (found) => found.flat(),
      );
    }
    return Effect.flatMap(boardVersions(records.map((board) => board.id)), (versions) =>
      Effect.map(
        Effect.forEach(
          records,
          (board) => {
            const version = versions.get(board.id);
            const cached = boardStates.get(board.id);
            if (
              cached !== undefined &&
              version !== undefined &&
              cached.seq === version.seq &&
              cached.head === version.head
            ) {
              return Effect.succeed([{ board, state: cached.state }]);
            }
            return readOneBoard(board, version);
          },
          { concurrency: "unbounded" },
        ),
        (found) => found.flat(),
      ),
    );
  };

  const forgetBoardState = (id: BoardId) => boardStates.delete(id);

  return { readBoards, readBoardContents, forgetBoardState };
};
