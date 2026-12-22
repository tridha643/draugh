import { FEED_ITEM_FIELDS, WORKSPACE_FIELDS } from "../../../domain/projection.ts";
import {
  type BoardId,
  CreateBoardRequest,
  CreateProjectRequest,
  FeedQuery,
  type FeedView,
  type ProjectId,
  UpdateBoardRequest,
  UpdateProjectRequest,
  type WorkspaceView,
  parseBoardId,
  parseProjectId,
} from "../../../domain/workspace.ts";
import { decodeRequestInput } from "../request-body.ts";
import type { AuthedCtx, RequestCtx } from "../request-context.ts";
import {
  decodePathParam,
  orNotFound,
  projectFields,
  projectListFields,
  queryFieldMask,
  queryRecord,
  wantsNdjson,
} from "../request-params.ts";
import { memoJsonBuf, sendJson, sendJsonRaw, sendNdjson } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";

const workspaceBuf = memoJsonBuf<WorkspaceView>();

const feedBuf = memoJsonBuf<FeedView>();

const projectIdParam = (ctx: RequestCtx): ProjectId => {
  const raw = decodePathParam(ctx.params["id"]);
  return orNotFound(parseProjectId(raw), `project ${raw} not found`);
};

const boardIdParam = (ctx: RequestCtx): BoardId => {
  const raw = decodePathParam(ctx.params["id"]);
  return orNotFound(parseBoardId(raw), `board ${raw} not found`);
};

const workspace = async (ctx: AuthedCtx): Promise<void> => {
  const fields = queryFieldMask(ctx.url, WORKSPACE_FIELDS);
  const view = await ctx.opts.workspace.view(ctx.caller);
  if (fields !== null) return sendJson(ctx.res, 200, projectFields(view, fields));
  sendJsonRaw(ctx.res, 200, workspaceBuf(view));
};

const feed = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(FeedQuery, queryRecord(ctx.url, ["limit", "cursor"]), "feed query");
  const fields = queryFieldMask(ctx.url, FEED_ITEM_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const view = await ctx.opts.workspace.feed(query, ctx.caller);
  if (ndjson) return sendNdjson(ctx.res, projectListFields(view.items, fields));
  if (fields !== null) return sendJson(ctx.res, 200, { ...view, items: projectListFields(view.items, fields) });
  sendJsonRaw(ctx.res, 200, feedBuf(view));
};

const deleteProject = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteProject(projectIdParam(ctx), ctx.caller));

const deleteBoard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteBoard(boardIdParam(ctx), ctx.caller));

export const workspaceRoutes = {
  "GET /v1/workspace": workspace,
  "GET /v1/feed": feed,
  "POST /v1/projects": jsonBodyRoute(201, CreateProjectRequest, (req, ctx) =>
    ctx.opts.workspace.createProject(req, ctx.caller),
  ),
  "PATCH /v1/projects/:id": jsonBodyRoute(200, UpdateProjectRequest, (req, ctx) =>
    ctx.opts.workspace.updateProject(projectIdParam(ctx), req, ctx.caller),
  ),
  "DELETE /v1/projects/:id": deleteProject,
  "POST /v1/boards": jsonBodyRoute(201, CreateBoardRequest, (req, ctx) =>
    ctx.opts.workspace.createBoard(req, ctx.caller),
  ),
  "PATCH /v1/boards/:id": jsonBodyRoute(200, UpdateBoardRequest, (req, ctx) =>
    ctx.opts.workspace.updateBoard(boardIdParam(ctx), req, ctx.caller),
  ),
  "DELETE /v1/boards/:id": deleteBoard,
} satisfies AuthedRouteHandlers;
