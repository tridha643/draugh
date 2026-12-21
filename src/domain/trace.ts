import { Option, Predicate, Schema } from "effect";
import { CardId } from "./board.ts";
import { decodeIndexCursor, encodeIndexCursor } from "./projection.ts";

/** `prompt` is the human's turn; `message`, `reasoning`, and `tool` are the agent's replies, thinking, and tool calls. */
export const TRACE_STEP_KINDS = ["prompt", "message", "reasoning", "tool"] as const;
/** A tool call is `running` until its result arrives as `ok` or `error`. */
export const TRACE_STEP_STATUSES = ["ok", "error", "running"] as const;

/** Most trace steps one board keeps; older steps roll off (`POST /v1/trace`). */
export const MAX_TRACE_STEPS = 2000;
export const MAX_TRACE_TITLE_CHARS = 240;
export const MAX_TRACE_DETAIL_CHARS = 4000;
const MAX_TRACE_TOOL_CHARS = 80;
const MAX_TRACE_SOURCE_CHARS = 128;
const MAX_TIMESTAMP_CHARS = 40;

const capped = (max: number) => Schema.String.pipe(Schema.check(Schema.isMaxLength(max)));

const TraceTitle = capped(MAX_TRACE_TITLE_CHARS);
/** Transcript or session a step was synced from; a re-sync replaces that source's steps. */
export const TraceSource = Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, MAX_TRACE_SOURCE_CHARS)));

/** One step of an agent trace: `title` is the one-line summary, `detail` the expandable body. */
export const TraceStep = Schema.Struct({
  kind: Schema.Literals(TRACE_STEP_KINDS),
  title: TraceTitle,
  detail: Schema.optionalKey(capped(MAX_TRACE_DETAIL_CHARS)),
  /** ISO 8601 time the step happened. */
  timestamp: Schema.optionalKey(capped(MAX_TIMESTAMP_CHARS)),
  status: Schema.optionalKey(Schema.Literals(TRACE_STEP_STATUSES)),
  /** Tool name for `tool` steps, e.g. `Bash` or `mcp__draugh__write_card`. */
  tool: Schema.optionalKey(capped(MAX_TRACE_TOOL_CHARS)),
  durationMs: Schema.optionalKey(Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))),
  /** Card the step created or updated; the Timeline links to it. */
  cardId: Schema.optionalKey(CardId),
  source: Schema.optionalKey(TraceSource),
});
export type TraceStep = typeof TraceStep.Type;

const TRACE_ASSET_URL_RE = /^(?:https:\/\/\S+|\/a\/[A-Za-z0-9][A-Za-z0-9_.-]{0,136})$/;
/** Full trace file to download: an `https://` URL or an uploaded `/a/<id>` asset. */
const TraceAssetUrl = Schema.String.pipe(Schema.check(Schema.isPattern(TRACE_ASSET_URL_RE)));

/**
 * `trace` card content: inline `steps`, an `assetUrl` pointing at the full
 * JSON / JSONL trace, or both.
 */
export const TraceDocument = Schema.Struct({
  title: Schema.optionalKey(TraceTitle),
  steps: Schema.optionalKey(Schema.Array(TraceStep)),
  assetUrl: Schema.optionalKey(TraceAssetUrl),
});

/** A `trace` card's content as read for rendering: absent or malformed fields are `null` or empty. */
export interface TraceContent {
  readonly title: string | null;
  readonly steps: ReadonlyArray<TraceStep>;
  readonly assetUrl: string | null;
}

/** `text` cut to `max` chars, ending in an ellipsis when it was longer. */
export const clipText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const TEXT_CAPS = [
  ["title", MAX_TRACE_TITLE_CHARS],
  ["detail", MAX_TRACE_DETAIL_CHARS],
  ["tool", MAX_TRACE_TOOL_CHARS],
] as const;

const decodeStep = Schema.decodeUnknownOption(TraceStep);

/** One step from untrusted JSON: over-long text is clipped, and anything else malformed drops the step. */
export const coerceTraceStep = (raw: unknown): ReadonlyArray<TraceStep> => {
  if (!Predicate.isObject(raw)) return [];
  const clipped = TEXT_CAPS.flatMap(([key, cap]) => {
    const value = raw[key];
    return Predicate.isString(value) ? [[key, clipText(value, cap)] as const] : [];
  });
  return Option.toArray(decodeStep({ ...raw, ...Object.fromEntries(clipped) }));
};

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeFields = Schema.decodeUnknownOption(
  Schema.Struct({
    title: Schema.optionalKey(Schema.Unknown),
    steps: Schema.optionalKey(Schema.Unknown),
    assetUrl: Schema.optionalKey(Schema.Unknown),
  }),
);
const decodeTitle = Schema.decodeUnknownOption(TraceDocument.fields.title);
const decodeAssetUrl = Schema.decodeUnknownOption(TraceDocument.fields.assetUrl);

const EMPTY_TRACE: TraceContent = { title: null, steps: [], assetUrl: null };

const stepsOf = (raw: unknown): ReadonlyArray<TraceStep> => (Array.isArray(raw) ? raw.flatMap(coerceTraceStep) : []);

const documentOf = (raw: unknown): TraceContent =>
  Option.match(decodeFields(raw), {
    onNone: () => EMPTY_TRACE,
    onSome: (fields) => ({
      title: Option.getOrNull(decodeTitle(fields.title)),
      steps: stepsOf(fields.steps),
      assetUrl: Option.getOrNull(decodeAssetUrl(fields.assetUrl)),
    }),
  });

/** A step array, a lone step object, or a `TraceDocument`. */
const fromJson = (raw: unknown): TraceContent => {
  const steps = [...stepsOf(raw), ...coerceTraceStep(raw)];
  return steps.length > 0 ? { ...EMPTY_TRACE, steps } : documentOf(raw);
};

const lineStep = (line: string): ReadonlyArray<TraceStep> =>
  Option.match(decodeJson(line), { onNone: () => [], onSome: coerceTraceStep });

/**
 * Reads a `trace` card body without ever failing: a `TraceDocument`, a bare JSON array of steps, or JSONL with
 * one step per line. Steps that do not fit `TraceStep` are dropped.
 */
export const parseTraceContent = (content: string): TraceContent =>
  Option.match(decodeJson(content), {
    onNone: () => ({ ...EMPTY_TRACE, steps: content.split("\n").flatMap(lineStep) }),
    onSome: fromJson,
  });

const TraceLimit = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_TRACE_STEPS })));

/** `GET /v1/trace`: the newest `limit` steps of the board's agent trace (default 200); optional keyset `cursor`. */
export const ReadTraceQuery = Schema.Struct({
  limit: Schema.optionalKey(TraceLimit),
  cursor: Schema.optionalKey(Schema.String),
});
export type ReadTraceQuery = typeof ReadTraceQuery.Type;

/**
 * `POST /v1/trace`: appends `steps` to the board's agent trace. With `source`, the steps previously synced from
 * that source are replaced first, so re-syncing a growing transcript never duplicates.
 */
export const SyncTraceRequest = Schema.Struct({
  steps: Schema.Array(TraceStep).pipe(Schema.check(Schema.isMaxLength(MAX_TRACE_STEPS))),
  source: Schema.optionalKey(TraceSource),
});
export type SyncTraceRequest = typeof SyncTraceRequest.Type;

/** The board's trace after a sync: other sources' steps, then `req.steps` stamped with `req.source`, newest kept. */
export const mergeTraceSteps = (prior: ReadonlyArray<TraceStep>, req: SyncTraceRequest): ReadonlyArray<TraceStep> => {
  const { source, steps } = req;
  if (source === undefined) return [...prior, ...steps].slice(-MAX_TRACE_STEPS);
  const kept = prior.filter((step) => step.source !== source);
  return [...kept, ...steps.map((step) => ({ ...step, source }))].slice(-MAX_TRACE_STEPS);
};

const DEFAULT_TRACE_LIMIT = 200;

/** `GET /v1/trace` result: `steps` oldest first, `count` the board's total. */
export interface TraceView {
  readonly steps: ReadonlyArray<TraceStep>;
  readonly count: number;
  readonly nextCursor?: string | null;
}

const MAX_TRACE_VIEW_LIMITS = 16;
const traceViewCache = new WeakMap<ReadonlyArray<TraceStep>, Map<number, TraceView>>();

export const traceView = (steps: ReadonlyArray<TraceStep>, query: ReadTraceQuery): TraceView => {
  const limit = query.limit ?? DEFAULT_TRACE_LIMIT;
  if (query.cursor !== undefined) {
    const before = decodeIndexCursor(query.cursor) ?? steps.length;
    const end = Math.min(before, steps.length);
    const start = Math.max(0, end - limit);
    return {
      steps: steps.slice(start, end),
      count: steps.length,
      nextCursor: start !== 0 ? encodeIndexCursor(start) : null,
    };
  }
  let byLimit = traceViewCache.get(steps);
  const cached = byLimit?.get(limit);
  if (cached !== undefined) return cached;
  const view: TraceView = { steps: steps.slice(-limit), count: steps.length };
  if (byLimit === undefined) {
    byLimit = new Map();
    traceViewCache.set(steps, byLimit);
  }
  if (byLimit.size !== MAX_TRACE_VIEW_LIMITS) byLimit.set(limit, view);
  return view;
};

/** `POST /v1/trace` result: steps accepted from this request and the board's new total. */
export interface TraceSyncView {
  readonly added: number;
  readonly count: number;
}
