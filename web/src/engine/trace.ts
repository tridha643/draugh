/** Agent trace steps, mirrored from the server's `src/domain/trace.ts`. */
export type TraceStepKind = "prompt" | "message" | "reasoning" | "tool";
export type TraceStatus = "ok" | "error" | "running";

export interface TraceStep {
  readonly kind: TraceStepKind;
  readonly title: string;
  readonly detail?: string;
  readonly timestamp?: string;
  readonly status?: TraceStatus;
  readonly tool?: string;
  readonly durationMs?: number;
  /** Card the step created or updated; the Timeline links to it. */
  readonly cardId?: string;
  readonly source?: string;
}

/** A `trace` card's content: inline `steps`, an `assetUrl` to the full JSON / JSONL trace, or both. */
export interface TraceContent {
  readonly title: string | null;
  readonly steps: readonly TraceStep[];
  readonly assetUrl: string | null;
}

/** Most steps a card or the Timeline renders; matches the server's `MAX_TRACE_STEPS`. */
export const MAX_TRACE_STEPS = 2000;

const KINDS: readonly TraceStepKind[] = ["prompt", "message", "reasoning", "tool"];
const STATUSES: readonly TraceStatus[] = ["ok", "error", "running"];
const ASSET_URL_RE = /^(?:https:\/\/\S+|\/a\/[A-Za-z0-9][A-Za-z0-9_.-]{0,136})$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

function toStep(raw: unknown): TraceStep[] {
  if (!isObj(raw) || typeof raw.title !== "string") return [];
  const kind = KINDS.find((k) => k === raw.kind);
  if (!kind) return [];
  const status = STATUSES.find((s) => s === raw.status);
  const durationMs = typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) && raw.durationMs >= 0 ? raw.durationMs : undefined;
  const optional = { detail: optStr(raw.detail), timestamp: optStr(raw.timestamp), status, tool: optStr(raw.tool), durationMs, cardId: optStr(raw.cardId), source: optStr(raw.source) };
  return [{ kind, title: raw.title, ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)) }];
}

/** Wire → steps; anything that is not a step is dropped, and only the newest `MAX_TRACE_STEPS` are kept. */
export function toTraceSteps(raw: unknown): TraceStep[] {
  return Array.isArray(raw) ? raw.flatMap(toStep).slice(-MAX_TRACE_STEPS) : [];
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const EMPTY: TraceContent = { title: null, steps: [], assetUrl: null };

/** Reads a `trace` card body or a downloaded trace file: a trace document, a bare step array, or JSONL. Never throws. */
export function parseTraceContent(content: string): TraceContent {
  const raw = parseJson(content);
  if (raw === undefined) return { ...EMPTY, steps: toTraceSteps(content.split("\n").map(parseJson)) };
  const steps = Array.isArray(raw) ? toTraceSteps(raw) : toTraceSteps([raw]);
  if (steps.length > 0 || !isObj(raw)) return { ...EMPTY, steps };
  const assetUrl = optStr(raw.assetUrl);
  return { title: optStr(raw.title) ?? null, steps: toTraceSteps(raw.steps), assetUrl: assetUrl !== undefined && ASSET_URL_RE.test(assetUrl) ? assetUrl : null };
}

/** `850ms` under a second, `2.5s` under a minute, then `1m 05s`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export interface TraceTally {
  readonly total: number;
  readonly errors: number;
  readonly running: number;
}

export function tallyTrace(steps: readonly TraceStep[]): TraceTally {
  return { total: steps.length, errors: steps.filter((s) => s.status === "error").length, running: steps.filter((s) => s.status === "running").length };
}

/** `12 steps`, `1 step · 1 failed`, `8 steps · 2 running`. */
export function tallyLabel({ total, errors, running }: TraceTally): string {
  const parts = [`${total} ${total === 1 ? "step" : "steps"}`];
  if (errors > 0) parts.push(`${errors} failed`);
  if (running > 0) parts.push(`${running} running`);
  return parts.join(" · ");
}

/** One human prompt and everything the agent did in answer; `prompt` is null for steps before the first prompt. */
export interface TraceTurn {
  readonly prompt: TraceStep | null;
  readonly steps: readonly TraceStep[];
}

/** Splits a chronological trace at each `prompt` step. */
export function groupTurns(steps: readonly TraceStep[]): TraceTurn[] {
  const turns: { prompt: TraceStep | null; steps: TraceStep[] }[] = [];
  for (const step of steps) {
    const last = turns.at(-1);
    if (step.kind === "prompt" || !last) turns.push(step.kind === "prompt" ? { prompt: step, steps: [] } : { prompt: null, steps: [step] });
    else last.steps.push(step);
  }
  return turns;
}

const slug = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "trace";

/** The inline steps as a downloadable file: pretty JSON, or one step per line for JSONL. */
export function traceFile(title: string, steps: readonly TraceStep[], format: "json" | "jsonl"): { readonly name: string; readonly text: string; readonly mimeType: string } {
  return format === "json"
    ? { name: `${slug(title)}.json`, text: `${JSON.stringify({ title, steps }, null, 2)}\n`, mimeType: "application/json" }
    : { name: `${slug(title)}.jsonl`, text: steps.map((s) => `${JSON.stringify(s)}\n`).join(""), mimeType: "application/x-ndjson" };
}
