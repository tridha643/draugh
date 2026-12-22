import { Context, type Effect, type Scope } from "effect";
import type { Palette } from "../domain/board.ts";
import type { BoardId, WorkspaceRegistry } from "../domain/workspace.ts";
import type { InternalError } from "./errors.ts";
import type { EventBusShape } from "./events.ts";
import type { BoardStoreShape } from "./board-store.ts";

export interface BoardPorts {
  readonly store: BoardStoreShape;
  readonly bus: EventBusShape;
}

export interface BoardVersion {
  readonly seq: number;
  readonly head: string | null;
}

export interface WorkspaceStoreShape {
  readonly read: () => Effect.Effect<WorkspaceRegistry, InternalError>;
  readonly update: <A, E>(
    change: (latest: WorkspaceRegistry) => Effect.Effect<readonly [WorkspaceRegistry, A], E>,
  ) => Effect.Effect<readonly [WorkspaceRegistry, A], E | InternalError>;
  readonly openBoard: (id: BoardId, defaultPalette?: Palette) => Effect.Effect<BoardPorts, InternalError, Scope.Scope>;
  readonly dropBoard: (id: BoardId) => Effect.Effect<void, InternalError>;
  readonly boardVersions?: (
    ids: ReadonlyArray<BoardId>,
  ) => Effect.Effect<ReadonlyMap<BoardId, BoardVersion>, InternalError>;
}

export class WorkspaceStore extends Context.Service<WorkspaceStore, WorkspaceStoreShape>()(
  "draugh/ports/workspace/WorkspaceStore",
) {}
