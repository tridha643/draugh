import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  MAX_TRACE_DETAIL_CHARS,
  MAX_TRACE_TITLE_CHARS,
  ReadTraceQuery,
  SyncTraceRequest,
  TraceDocument,
  TraceSource,
  TraceStep,
  clipText,
  coerceTraceStep,
  mergeTraceSteps,
  parseTraceContent,
  traceView,
} from "./trace.ts";
import { MAX_TRACE_STEPS, TRACE_STEP_KINDS, TRACE_STEP_STATUSES } from "./trace-format.ts";

const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Schema.decodeUnknownOption(schema as Schema.Codec<unknown>)(value)._tag === "Some";

const step = (title: string, extra: Partial<TraceStep> = {}): TraceStep => ({ kind: "tool", title, ...extra });
const steps = (count: number, prefix = "s"): Array<TraceStep> =>
  Array.from({ length: count }, (_, i) => step(`${prefix}${i}`));

describe("domain/trace schemas", () => {
  it("pins the vocabularies and caps", () => {
    expect(TRACE_STEP_KINDS).toEqual(["prompt", "message", "reasoning", "tool"]);
    expect(TRACE_STEP_STATUSES).toEqual(["ok", "error", "running"]);
    expect([MAX_TRACE_STEPS, MAX_TRACE_TITLE_CHARS, MAX_TRACE_DETAIL_CHARS]).toEqual([2000, 240, 4000]);
  });

  it("accepts a full step and rejects each field past its bound", () => {
    const full = {
      kind: "tool",
      title: "t".repeat(240),
      detail: "d".repeat(4000),
      timestamp: "2".repeat(40),
      status: "running",
      tool: "x".repeat(80),
      durationMs: 0,
      cardId: "plan",
      source: "s".repeat(128),
    };
    expect(Schema.decodeUnknownSync(TraceStep)(full)).toEqual(full);
    expect(accepts(TraceStep, { kind: "prompt", title: "" })).toBe(true);
    const bad: ReadonlyArray<Record<string, unknown>> = [
      { title: "t".repeat(241) },
      { detail: "d".repeat(4001) },
      { timestamp: "2".repeat(41) },
      { tool: "x".repeat(81) },
      { source: "s".repeat(129) },
      { source: "" },
      { durationMs: -1 },
      { durationMs: Number.POSITIVE_INFINITY },
      { status: "done" },
      { kind: "note" },
      { cardId: "Not A Card" },
    ];
    expect(bad.filter((patch) => accepts(TraceStep, { ...full, ...patch }))).toEqual([]);
    expect(accepts(TraceSource, "a")).toBe(true);
  });

  it("accepts trace documents whose assetUrl is https or an uploaded asset", () => {
    const longest = `/a/${"a".repeat(137)}`;
    const good = ["https://example.com/t.jsonl", "/a/0b9c-1.jsonl", "/a/Trace_1.json", longest];
    expect(good.filter((assetUrl) => accepts(TraceDocument, { assetUrl }))).toEqual(good);
    const bad = [
      "http://example.com/t.jsonl",
      "https://",
      "https://a b",
      "x https://a.b",
      "/a/",
      "/a/.hidden",
      "/a/a/b",
      `${longest}a`,
      "/b/trace.json",
      "x/a/trace.json",
    ];
    expect(bad.filter((assetUrl) => accepts(TraceDocument, { assetUrl }))).toEqual([]);
    expect(accepts(TraceDocument, {})).toBe(true);
    expect(accepts(TraceDocument, { title: "t".repeat(241) })).toBe(false);
    expect(accepts(TraceDocument, { steps: [{ kind: "tool" }] })).toBe(false);
  });

  it("bounds the read limit and the sync batch", () => {
    expect([1, 2000].filter((limit) => accepts(ReadTraceQuery, { limit }))).toEqual([1, 2000]);
    expect([0, 2001, 1.5].filter((limit) => accepts(ReadTraceQuery, { limit }))).toEqual([]);
    expect(accepts(ReadTraceQuery, {})).toBe(true);
    expect(accepts(SyncTraceRequest, { steps: steps(2000), source: "a.jsonl" })).toBe(true);
    expect(accepts(SyncTraceRequest, { steps: steps(2001) })).toBe(false);
    expect(accepts(SyncTraceRequest, { steps: [], source: "" })).toBe(false);
    expect(accepts(SyncTraceRequest, {})).toBe(false);
  });
});

describe("domain/trace clipText and coerceTraceStep", () => {
  it("clips only text longer than the cap, ending in an ellipsis", () => {
    expect(clipText("abcd", 4)).toBe("abcd");
    expect(clipText("abcde", 4)).toBe("abc…");
  });

  it("clips over-long title, detail, and tool, and keeps the other fields", () => {
    expect(
      coerceTraceStep({ kind: "tool", title: "t".repeat(240), detail: "d".repeat(4000), tool: "x".repeat(80) }),
    ).toEqual([{ kind: "tool", title: "t".repeat(240), detail: "d".repeat(4000), tool: "x".repeat(80) }]);
    expect(
      coerceTraceStep({
        kind: "tool",
        title: "t".repeat(241),
        detail: "d".repeat(4001),
        tool: "x".repeat(81),
        status: "ok",
        cardId: "plan",
      }),
    ).toEqual([
      {
        kind: "tool",
        title: `${"t".repeat(239)}…`,
        detail: `${"d".repeat(3999)}…`,
        tool: `${"x".repeat(79)}…`,
        status: "ok",
        cardId: "plan",
      },
    ]);
  });

  it("drops anything that is not a valid step", () => {
    const longList = Array.from({ length: 241 }, () => "a");
    const bad = [
      null,
      undefined,
      "step",
      7,
      [],
      [{ kind: "tool", title: "x" }],
      {},
      { kind: "tool" },
      { kind: "tool", title: 7 },
      { kind: "tool", title: longList },
      { kind: "tool", title: "x", timestamp: "2".repeat(41) },
      { kind: "tool", title: "x", status: "done" },
    ];
    expect(bad.flatMap(coerceTraceStep)).toEqual([]);
  });
});

describe("domain/trace parseTraceContent", () => {
  it("reads a trace document, keeping valid fields and dropping the rest", () => {
    const content = JSON.stringify({
      title: "Build log",
      steps: [step("a"), { kind: "nope", title: "x" }, step("b", { status: "error" })],
      assetUrl: "/a/trace.jsonl",
    });
    expect(parseTraceContent(content)).toEqual({
      title: "Build log",
      steps: [step("a"), step("b", { status: "error" })],
      assetUrl: "/a/trace.jsonl",
    });
    expect(parseTraceContent(JSON.stringify({ title: 7, steps: "x", assetUrl: "ftp://x" }))).toEqual({
      title: null,
      steps: [],
      assetUrl: null,
    });
    expect(parseTraceContent(JSON.stringify({ assetUrl: "https://x.dev/t.json" }))).toEqual({
      title: null,
      steps: [],
      assetUrl: "https://x.dev/t.json",
    });
  });

  it("reads a bare step array, a lone step, and JSONL", () => {
    const empty = { title: null, assetUrl: null };
    expect(parseTraceContent(JSON.stringify([step("a"), 5, step("b")]))).toEqual({
      ...empty,
      steps: [step("a"), step("b")],
    });
    expect(parseTraceContent(JSON.stringify(step("solo")))).toEqual({ ...empty, steps: [step("solo")] });
    const jsonl = `${JSON.stringify(step("a"))}\nnot json\n\n${JSON.stringify(step("b"))}\n{"kind":"tool","ti`;
    expect(parseTraceContent(jsonl)).toEqual({ ...empty, steps: [step("a"), step("b")] });
  });

  it("returns an empty trace for content with no steps", () => {
    const empty = { title: null, steps: [], assetUrl: null };
    expect(["", "not json", "5", "null", '"text"', "[]", "[1,2]"].map(parseTraceContent)).toEqual(
      Array.from({ length: 7 }, () => empty),
    );
  });
});

describe("domain/trace mergeTraceSteps and traceView", () => {
  it("appends steps without a source and keeps only the newest 2000", () => {
    expect(mergeTraceSteps([step("a", { source: "t1" })], { steps: [step("b")] })).toEqual([
      step("a", { source: "t1" }),
      step("b"),
    ]);
    const merged = mergeTraceSteps(steps(1999, "old"), { steps: steps(2, "new") });
    expect(merged).toHaveLength(2000);
    expect(merged[0]).toEqual(step("old1"));
    expect(merged[1999]).toEqual(step("new1"));
  });

  it("replaces the steps of a re-synced source and stamps the new ones", () => {
    const prior = [step("a", { source: "t1" }), step("b", { source: "t2" }), step("c")];
    expect(mergeTraceSteps(prior, { source: "t1", steps: [step("a2"), step("a3", { source: "other" })] })).toEqual([
      step("b", { source: "t2" }),
      step("c"),
      step("a2", { source: "t1" }),
      step("a3", { source: "t1" }),
    ]);
    const merged = mergeTraceSteps(steps(1999, "old"), { source: "t1", steps: steps(2, "new") });
    expect(merged).toHaveLength(2000);
    expect(merged[0]).toEqual(step("old1"));
    expect(merged[1999]).toEqual(step("new1", { source: "t1" }));
  });

  it("views the newest steps, 200 by default, with the total count", () => {
    const all = steps(201);
    const defaultView = traceView(all, {});
    expect(defaultView).toEqual({ steps: all.slice(1), count: 201 });
    expect(traceView(all, {})).toBe(defaultView);
    const limView = traceView(all, { limit: 2 });
    expect(limView).toEqual({ steps: [step("s199"), step("s200")], count: 201 });
    expect(traceView(all, { limit: 2 })).toBe(limView);
    expect(traceView([...all], {})).not.toBe(defaultView);
    expect(traceView([], {})).toEqual({ steps: [], count: 0 });
    // Bounds per-array limit cache to 16 distinct limits.
    const fresh = steps(30);
    const cached = Array.from({ length: 16 }, (_, i) => traceView(fresh, { limit: i + 1 }));
    expect(traceView(fresh, { limit: 16 })).toBe(cached[15]);
    const seventeenthA = traceView(fresh, { limit: 17 });
    const seventeenthB = traceView(fresh, { limit: 17 });
    expect(seventeenthB).not.toBe(seventeenthA);
  });
});
