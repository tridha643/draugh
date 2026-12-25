import { Schema } from "effect";
import type { BoardListView } from "../../domain/views.ts";
import {
  BoardId,
  CreateBoardRequest,
  DEFAULT_BOARD_ID,
  CreateProjectRequest,
  ProjectId,
} from "../../domain/workspace.ts";
import { type ToolOutput, jsonResult } from "./tool-output.ts";
import { defineBoardTool, READ_ONLY, defineTool, LOCAL_CREATE, LOCAL_UPDATE } from "./tool-definition.ts";
import { OptionalBoardId, SinceArg, NoArgs, BoardIdArg } from "./tool-schemas.ts";

const boardSnapshotCache = new WeakMap<BoardListView, ToolOutput>();

const cachedBoardResult = (view: BoardListView, boardId: BoardId): ToolOutput => {
  const cached = boardSnapshotCache.get(view);
  if (cached !== undefined) return cached;
  const out = jsonResult(boardId === DEFAULT_BOARD_ID ? view : { ...view, boardId });
  boardSnapshotCache.set(view, out);
  return out;
};

export const boardSnapshotTool = defineBoardTool({
  name: "board_snapshot",
  title: "Board snapshot",
  description:
    "Start here for card IDs, titles, frames, revisions, baseVersion, lineage edges, open marks, ink, canvas frames and any reservations by agents. Use read_card for card bodies. The result includes boardId outside main.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({ boardId: OptionalBoardId, since: SinceArg }),
  run: async (a, h, caller, _workspace, boardId) => {
    const [view, { reservations }] = await Promise.all([h.snapshot(a, caller), h.reservations(caller)]);
    const board = cachedBoardResult(view, boardId);
    // why: the cached result must stay free of reservations, which change without a new Board sequence.
    return reservations.length === 0 ? board : jsonResult({ ...view, ...board.structured, reservations });
  },
});

export const listProjectsTool = defineTool({
  name: "list_projects",
  title: "List projects",
  description:
    "Find project and board IDs across the workspace, including settled boards, card counts, open mark counts and the url to give the human. Pass boardId on a board tool to target that board for one call.",
  hints: READ_ONLY,
  scope: "read",
  input: NoArgs,
  run: async (_args, _h, caller, workspace) => jsonResult(await workspace.view(caller)),
});

export const createProjectTool = defineTool({
  name: "create_project",
  title: "Create project",
  description: "Create a project to group boards. Returns the project record.",
  hints: LOCAL_CREATE,
  scope: "write",
  input: Schema.Struct({
    name: CreateProjectRequest.fields.name.annotate({ description: "Project name, 1-80 characters." }),
    id: Schema.optionalKey(ProjectId.annotate({ description: "Project id slug. Omit to derive one from name." })),
  }),
  recover: { conflict: "A project with that id exists. Call list_projects, then pick another id or omit id." },
  run: async (a, _h, caller, workspace) => jsonResult(await workspace.createProject(a, caller)),
});

export const createBoardTool = defineTool({
  name: "create_board",
  title: "Create board",
  description:
    "Create an empty board under a projectId from list_projects. Returns the new board summary with the url to give the human. Pass its id as boardId on subsequent calls. The session default stays unchanged.",
  hints: LOCAL_CREATE,
  scope: "write",
  input: Schema.Struct({
    projectId: CreateBoardRequest.fields.projectId.annotate({ description: "Project id from list_projects." }),
    name: CreateBoardRequest.fields.name.annotate({ description: "Board name, 1-80 characters." }),
    id: Schema.optionalKey(BoardId.annotate({ description: "Board id slug. Omit to derive one from name." })),
  }),
  recover: { conflict: "A board with that id exists. Call list_projects, then pick another id or omit id." },
  run: async (a, _h, caller, workspace) => jsonResult(await workspace.createBoard(a, caller)),
});

export const renameBoardTool = defineBoardTool({
  name: "rename_board",
  title: "Rename board",
  description: "Change a board's name. Its id, link and contents stay the same.",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: BoardIdArg,
    name: CreateBoardRequest.fields.name.annotate({ description: "New board name, 1-80 characters." }),
  }),
  run: async ({ name }, _h, caller, workspace, boardId) =>
    jsonResult(await workspace.updateBoard(boardId, { name }, caller)),
});

export const settleBoardTool = defineBoardTool({
  name: "settle_board",
  title: "Settle board",
  description:
    "Move the specified board to Settled and remove its cards from board_feed. Pass settled=false to reopen it. The board and its contents remain available.",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: BoardIdArg,
    settled: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true settles the board; false reopens it.",
      default: true,
    }),
  }),
  run: async (a, _h, caller, workspace, boardId) =>
    jsonResult(await workspace.updateBoard(boardId, { settled: a.settled ?? true }, caller)),
});
