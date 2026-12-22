import { Option, Predicate, Schema } from "effect";
import { CardId } from "./board-ids.ts";
import { decodeIndexCursor, encodeIndexCursor } from "./projection.ts";
import { MAX_TRACE_STEPS, TRACE_ASSET_URL_RE, TRACE_STEP_KINDS, TRACE_STEP_STATUSES } from "./trace-format.ts";

export const MAX_TRACE_TITLE_CHARS = 240;
export const MAX_TRACE_DETAIL_CHARS = 4000;
const MAX_TRACE_TOOL_CHARS = 80;
const MAX_TRACE_SOURCE_CHARS = 128;
const MAX_TIMESTAMP_CHARS = 40;

const capped = (max: number) => Schema.String.pipe(Schema.check(Schema.isMaxLength(max)));

const TraceTitle = capped(MAX_TRACE_TITLE_CHARS);
export const TraceSource = Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, MAX_TRACE_SOURCE_CHARS)));

export const TraceStep = Schema.Struct({
  kind: Schema.Literals(TRACE_STEP_KINDS),
  title: TraceTitle,
  detail: Schema.optionalKey(capped(MAX_TRACE_DETAIL_CHARS)),
  timestamp: Schema.optionalKey(capped(MAX_TIMESTAMP_CHARS)),
  status: Schema.optionalKey(Schema.Literals(TRACE_STEP_STATUSES)),
  tool: Schema.optionalKey(capped(MAX_TRACE_TOOL_CHARS)),
  durationMs: Schema.optionalKey(Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))),
  cardId: Schema.optionalKey(CardId),
  source: Schema.optionalKey(TraceSource),
});
export type TraceStep = typeof TraceStep.Type;

const TraceAssetUrl = Schema.String.pipe(Schema.check(Schema.isPattern(TRACE_ASSET_URL_RE)));

export const TraceDocument = Schema.Struct({
  title: Schema.optionalKey(TraceTitle),
  steps: Schema.optionalKey(Schema.Array(TraceStep)),
  assetUrl: Schema.optionalKey(TraceAssetUrl),
});

interface TraceContent {
  readonly title: string | null;
  readonly steps: ReadonlyArray<TraceStep>;
  readonly assetUrl: string | null;
}

export const clipText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const TEXT_CAPS = [
  ["title", MAX_TRACE_TITLE_CHARS],
  ["detail", MAX_TRACE_DETAIL_CHARS],
  ["tool", MAX_TRACE_TOOL_CHARS],
] as const;

const decodeStep = Schema.decodeUnknownOption(TraceStep);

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

const fromJson = (raw: unknown): TraceContent => {
  const steps = [...stepsOf(raw), ...coerceTraceStep(raw)];
  return steps.length > 0 ? { ...EMPTY_TRACE, steps } : documentOf(raw);
};

const lineStep = (line: string): ReadonlyArray<TraceStep> =>
  Option.match(decodeJson(line), { onNone: () => [], onSome: coerceTraceStep });

export const parseTraceContent = (content: string): TraceContent =>
  Option.match(decodeJson(content), {
    onNone: () => ({ ...EMPTY_TRACE, steps: content.split("\n").flatMap(lineStep) }),
    onSome: fromJson,
  });

const TraceLimit = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_TRACE_STEPS })));

export const ReadTraceQuery = Schema.Struct({
  limit: Schema.optionalKey(TraceLimit),
  cursor: Schema.optionalKey(Schema.String),
});
export type ReadTraceQuery = typeof ReadTraceQuery.Type;

export const SyncTraceRequest = Schema.Struct({
  steps: Schema.Array(TraceStep).pipe(Schema.check(Schema.isMaxLength(MAX_TRACE_STEPS))),
  source: Schema.optionalKey(TraceSource),
});
export type SyncTraceRequest = typeof SyncTraceRequest.Type;

export const mergeTraceSteps = (prior: ReadonlyArray<TraceStep>, req: SyncTraceRequest): ReadonlyArray<TraceStep> => {
  const { source, steps } = req;
  if (source === undefined) return [...prior, ...steps].slice(-MAX_TRACE_STEPS);
  const kept = prior.filter((step) => step.source !== source);
  return [...kept, ...steps.map((step) => ({ ...step, source }))].slice(-MAX_TRACE_STEPS);
};

const DEFAULT_TRACE_LIMIT = 200;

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

export interface TraceSyncView {
  readonly added: number;
  readonly count: number;
}
