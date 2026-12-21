import { Context, type Effect, type Scope } from "effect";
import type { Palette } from "../domain/board.ts";
import type { BoardId, WorkspaceRegistry } from "../domain/workspace.ts";
import type { InternalError } from "./errors.ts";
import type { EventBusShape } from "./events.ts";
import type { BoardStoreShape } from "./board-store.ts";

/** One non-main board's own store and event log. */
export interface BoardPorts {
  readonly store: BoardStoreShape;
  readonly bus: EventBusShape;
}

/** Version tuple of one persisted board row, used to validate cached snapshots in a single round trip. */
export interface BoardVersion {
  readonly seq: number;
  readonly head: string | null;
}

/** Project and board registry plus per-board storage; board `main` stays the caller's existing store. */
export interface WorkspaceStoreShape {
  /** The persisted registry, seeded with project `default` and board `main` on first read. */
  readonly read: () => Effect.Effect<WorkspaceRegistry, InternalError>;
  /**
   * Saves the registry that `change(latest)` returns first, and returns both. The stored registry stays locked
   * meanwhile, so processes that share a database keep each other's changes. Saves nothing when `change` fails.
   */
  readonly update: <A, E>(
    change: (latest: WorkspaceRegistry) => Effect.Effect<readonly [WorkspaceRegistry, A], E>,
  ) => Effect.Effect<readonly [WorkspaceRegistry, A], E | InternalError>;
  /** Opens (creating when absent, seeded with `defaultPalette`) a board's store and bus; both close with the scope. */
  readonly openBoard: (id: BoardId, defaultPalette?: Palette) => Effect.Effect<BoardPorts, InternalError, Scope.Scope>;
  /** Removes a closed board's storage; a no-op when nothing is stored. */
  readonly dropBoard: (id: BoardId) => Effect.Effect<void, InternalError>;
  /** Optional single-round-trip freshness probe returning `{ seq, head }` for every requested board that exists. */
  readonly boardVersions?: (
    ids: ReadonlyArray<BoardId>,
  ) => Effect.Effect<ReadonlyMap<BoardId, BoardVersion>, InternalError>;
}

export class WorkspaceStore extends Context.Service<WorkspaceStore, WorkspaceStoreShape>()(
  "draugh/ports/workspace/WorkspaceStore",
) {}
