/** `prompt` is the human's turn; `message`, `reasoning`, and `tool` are the agent's replies, thinking, and tool calls. */
export const TRACE_STEP_KINDS = ["prompt", "message", "reasoning", "tool"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type TraceStepKind = (typeof TRACE_STEP_KINDS)[number];
/** A tool call is `running` until its result arrives as `ok` or `error`. */
export const TRACE_STEP_STATUSES = ["ok", "error", "running"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type TraceStepStatus = (typeof TRACE_STEP_STATUSES)[number];

/** Most trace steps one board keeps and the Timeline renders; older steps roll off (`POST /v1/trace`). */
export const MAX_TRACE_STEPS = 2000;

/** Full trace file to download: an `https://` URL or an uploaded `/a/<id>` asset. */
export const TRACE_ASSET_URL_RE = /^(?:https:\/\/\S+|\/a\/[A-Za-z0-9][A-Za-z0-9_.-]{0,136})$/;
