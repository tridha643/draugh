import { Context, type Effect, type Scope } from "effect";
import type { Palette } from "../domain/board.ts";
import type { BoardId, WorkspaceRegistry } from "../domain/workspace.ts";
import type { InternalError } from "./errors.ts";
import type { EventBusShape } from "./events.ts";
import type { GitBoardStoreShape } from "./git-store.ts";

/** One non-main board's own git store and event log. */
export interface BoardPorts {
  readonly store: GitBoardStoreShape;
  readonly bus: EventBusShape;
}

/** Project and board registry plus per-board storage; board `main` stays the caller's existing store. */
export interface WorkspaceStoreShape {
  /** The persisted registry, seeded with project `default` and board `main` on first read. */
  readonly read: () => Effect.Effect<WorkspaceRegistry, InternalError>;
  /** Atomic replace. */
  readonly write: (registry: WorkspaceRegistry) => Effect.Effect<void, InternalError>;
  /** Opens (creating when absent, seeded with `defaultPalette`) a board's store and bus; both close with the scope. */
  readonly openBoard: (id: BoardId, defaultPalette?: Palette) => Effect.Effect<BoardPorts, InternalError, Scope.Scope>;
  /** Removes a closed board's storage; a no-op when nothing is stored. */
  readonly dropBoard: (id: BoardId) => Effect.Effect<void, InternalError>;
}

export class WorkspaceStore extends Context.Service<WorkspaceStore, WorkspaceStoreShape>()(
  "draugh/ports/workspace/WorkspaceStore",
) {}
