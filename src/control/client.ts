import type { Caller, DeskApiHandlers } from "../domain/api.ts";
import type { WorkspaceHandlers } from "../domain/workspace.ts";
import type { BoardClient } from "../ports/client.ts";

/** One board's in-process handlers, acting as `caller`. */
export const localBoardClient = (
  workspace: WorkspaceHandlers,
  handlers: DeskApiHandlers,
  caller: Caller,
): BoardClient => ({
  snapshot: () => handlers.snapshot({}, caller),
  listMarks: (query) => handlers.listMarks(query, caller),
  waitForFeedback: (waitSeconds) => handlers.waitForFeedback(waitSeconds, caller),
  getCard: (id, raw) => handlers.getCard(id, { raw: raw === true }, caller),
  putCard: (id, req) => handlers.putCard(id, req, caller),
  ackMark: (id, req) => handlers.ackMark(id, req, caller),
  uploadAsset: (upload) => workspace.uploadAsset(upload, caller),
  events: (since) => handlers.subscribeEvents(since, caller),
});
