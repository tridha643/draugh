import { Effect, Random } from "effect";
import type { Caller } from "../domain/api.ts";
import {
  DEFAULT_BOARD_ID,
  DEFAULT_PROJECT_ID,
  applyBoardPatch,
  newBoardId,
  newProjectId,
  type BoardId,
  type BoardRecord,
  type BoardSummaryView,
  type ProjectId,
  type ProjectRecord,
  type WorkspaceHandlers,
  type WorkspaceRegistry,
} from "../domain/workspace.ts";
import { NotFoundError, type InternalError } from "../ports/errors.ts";
import { nowIso, requireHuman, requireScope } from "./feedback.ts";
import { idsOf, editConflict, findIn, replaceIn, invalidEdit } from "./workspace-registry.ts";

interface WorkspaceEditDeps {
  readonly persist: <A, E>(
    change: (latest: WorkspaceRegistry) => Effect.Effect<readonly [WorkspaceRegistry, A], E>,
    caller: Caller,
  ) => Effect.Effect<A, E | InternalError>;
  readonly dropBoards: (ids: ReadonlyArray<BoardId>) => Effect.Effect<unknown, InternalError>;
  readonly summary: (record: BoardRecord) => Effect.Effect<BoardSummaryView, NotFoundError | InternalError>;
}

export const makeWorkspaceEdits = ({ persist, dropBoards, summary }: WorkspaceEditDeps) => {
  const createProject = Effect.fn(function* (req: { readonly name: string; readonly id?: ProjectId }, caller: Caller) {
    yield* requireScope(caller, "write");
    const add = Effect.fn(function* (latest: WorkspaceRegistry) {
      const taken = idsOf(latest.projects);
      const id = req.id ?? newProjectId(req.name, taken);
      if (taken.has(id)) return yield* editConflict(`Project ${id}`);
      const project: ProjectRecord = { id, name: req.name, createdAt: yield* nowIso };
      return [{ ...latest, projects: [...latest.projects, project] }, project] as const;
    });
    return yield* persist(add, caller);
  });

  const updateProject = Effect.fn(function* (id: ProjectId, req: { readonly name: string }, caller: Caller) {
    yield* requireScope(caller, "edit");
    const rename = Effect.fn(function* (latest: WorkspaceRegistry) {
      const project = { ...(yield* findIn(latest.projects, id, `Project ${id}`)), name: req.name };
      return [{ ...latest, projects: replaceIn(latest.projects, project) }, project] as const;
    });
    return yield* persist(rename, caller);
  });

  const deleteProject = Effect.fn(function* (id: ProjectId, caller: Caller) {
    yield* requireHuman(caller, "delete projects");
    if (id === DEFAULT_PROJECT_ID) return yield* invalidEdit("Project default cannot be deleted.");
    const remove = Effect.fn(function* (latest: WorkspaceRegistry) {
      yield* findIn(latest.projects, id, `Project ${id}`);
      const owned = latest.boards.filter((board) => board.projectId === id).map((board) => board.id);
      if (owned.includes(DEFAULT_BOARD_ID)) {
        return yield* invalidEdit(`Project ${id} holds board main; move it to another project first.`);
      }
      yield* dropBoards(owned);
      const projects = latest.projects.filter((project) => project.id !== id);
      return [{ ...latest, projects, boards: latest.boards.filter((board) => board.projectId !== id) }, null] as const;
    });
    yield* persist(remove, caller);
    return { deleted: true as const };
  });

  const createBoard = Effect.fn(function* (
    req: { readonly projectId: ProjectId; readonly name: string; readonly id?: BoardId },
    caller: Caller,
  ) {
    yield* requireScope(caller, "write");
    const add = Effect.fn(function* (latest: WorkspaceRegistry) {
      yield* findIn(latest.projects, req.projectId, `Project ${req.projectId}`);
      const taken = idsOf(latest.boards);
      const id = req.id ?? newBoardId(req.name, taken);
      if (taken.has(id)) return yield* editConflict(`Board ${id}`);
      const now = yield* nowIso;
      const board: BoardRecord = {
        generation: `${now}/${yield* Random.nextInt}`,
        id,
        projectId: req.projectId,
        name: req.name,
        settled: false,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
      };
      return [{ ...latest, boards: [...latest.boards, board] }, board] as const;
    });
    return yield* summary(yield* persist(add, caller));
  });

  const updateBoard = Effect.fn(function* (
    id: BoardId,
    req: Parameters<WorkspaceHandlers["updateBoard"]>[1],
    caller: Caller,
  ) {
    yield* requireScope(caller, "edit");
    const patch = Effect.fn(function* (latest: WorkspaceRegistry) {
      const current = yield* findIn(latest.boards, id, `Board ${id}`);
      if (req.projectId !== undefined) yield* findIn(latest.projects, req.projectId, `Project ${req.projectId}`);
      const board = applyBoardPatch(current, req, yield* nowIso);
      return [{ ...latest, boards: replaceIn(latest.boards, board) }, board] as const;
    });
    return yield* summary(yield* persist(patch, caller));
  });

  const deleteBoard = Effect.fn(function* (id: BoardId, caller: Caller) {
    yield* requireHuman(caller, "delete boards");
    if (id === DEFAULT_BOARD_ID) return yield* invalidEdit("Board main cannot be deleted.");
    const remove = Effect.fn(function* (latest: WorkspaceRegistry) {
      yield* findIn(latest.boards, id, `Board ${id}`);
      yield* dropBoards([id]);
      return [{ ...latest, boards: latest.boards.filter((board) => board.id !== id) }, null] as const;
    });
    yield* persist(remove, caller);
    return { deleted: true as const };
  });

  return { createProject, updateProject, deleteProject, createBoard, updateBoard, deleteBoard };
};
