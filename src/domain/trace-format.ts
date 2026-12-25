export const TRACE_STEP_KINDS = ["prompt", "message", "reasoning", "tool"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type TraceStepKind = (typeof TRACE_STEP_KINDS)[number];
export const TRACE_STEP_STATUSES = ["ok", "error", "running"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type TraceStepStatus = (typeof TRACE_STEP_STATUSES)[number];

export const MAX_TRACE_STEPS = 2000;

export const TRACE_ASSET_URL_RE = /^(?:https:\/\/\S+|\/a\/[A-Za-z0-9][A-Za-z0-9_.-]{0,136})$/u;
