import { afterEach, describe, expect, it, vi } from "vitest";
import { DeskClient } from "./server-sync/deskClient";
import { formatDuration, groupTurns, parseTraceContent, tallyLabel, tallyTrace, toTraceSteps, traceFile, type TraceStep } from "./trace";
import { MAX_TRACE_STEPS } from "../../../src/domain/trace-format";

const step = (title: string, extra: Partial<TraceStep> = {}): TraceStep => ({ kind: "tool", title, ...extra });

describe("toTraceSteps", () => {
  it("keeps valid steps with only their well-formed optional fields", () => {
    const full = { kind: "tool", title: "Bash ls", detail: "d", timestamp: "2026-01-01T00:00:00Z", status: "ok", tool: "Bash", durationMs: 0, cardId: "plan", source: "t1" };
    expect(toTraceSteps([full])).toEqual([full]);
    expect(toTraceSteps([{ kind: "prompt", title: "", detail: "", status: "done", durationMs: -1, tool: 7, cardId: null, extra: true }])).toEqual([{ kind: "prompt", title: "" }]);
    expect(toTraceSteps([{ kind: "tool", title: "x", durationMs: Number.POSITIVE_INFINITY }, { kind: "tool", title: "y", durationMs: "5" }])).toEqual([step("x"), step("y")]);
  });

  it("drops non-steps and anything that is not an array", () => {
    expect(toTraceSteps([null, "x", 7, [], {}, { kind: "tool" }, { kind: "note", title: "x" }, { kind: "tool", title: 7 }])).toEqual([]);
    expect([null, undefined, "x", {}, step("solo")].map(toTraceSteps)).toEqual([[], [], [], [], []]);
  });

  it("keeps only the newest 2000 steps", () => {
    const many = Array.from({ length: MAX_TRACE_STEPS + 1 }, (_, i) => step(`s${i}`));
    const kept = toTraceSteps(many);
    expect(kept).toHaveLength(2000);
    expect(kept[0]).toEqual(step("s1"));
  });
});

describe("parseTraceContent", () => {
  it("reads a trace document", () => {
    expect(parseTraceContent(JSON.stringify({ title: "Build", steps: [step("a"), { kind: "nope", title: "x" }], assetUrl: "/a/t.jsonl" }))).toEqual({
      title: "Build",
      steps: [step("a")],
      assetUrl: "/a/t.jsonl",
    });
    expect(parseTraceContent(JSON.stringify({ title: 7, steps: "x", assetUrl: "ftp://x" }))).toEqual({ title: null, steps: [], assetUrl: null });
    expect(parseTraceContent(JSON.stringify({ assetUrl: "https://x.dev/t.json" })).assetUrl).toBe("https://x.dev/t.json");
    expect(parseTraceContent(JSON.stringify({ assetUrl: "http://x.dev/t.json" })).assetUrl).toBeNull();
    expect(parseTraceContent(JSON.stringify({ assetUrl: "javascript:alert(1)" })).assetUrl).toBeNull();
  });

  it("reads a bare step array, a lone step, and JSONL", () => {
    const empty = { title: null, assetUrl: null };
    expect(parseTraceContent(JSON.stringify([step("a"), 5, step("b")]))).toEqual({ ...empty, steps: [step("a"), step("b")] });
    expect(parseTraceContent(JSON.stringify(step("solo")))).toEqual({ ...empty, steps: [step("solo")] });
    expect(parseTraceContent(`${JSON.stringify(step("a"))}\nnot json\n\n${JSON.stringify(step("b"))}\n{"kind":"tool","ti`)).toEqual({ ...empty, steps: [step("a"), step("b")] });
  });

  it("returns an empty trace for content with no steps", () => {
    const empty = { title: null, steps: [], assetUrl: null };
    expect(["", "not json", "5", "null", '"text"', "[]", "[1,2]"].map(parseTraceContent)).toEqual(Array.from({ length: 7 }, () => empty));
  });
});

describe("formatDuration", () => {
  it("scales from milliseconds to minutes", () => {
    expect([0, 849.6, 999, 1000, 2540, 59_940, 60_000, 65_400, 3_599_600].map(formatDuration)).toEqual(["0ms", "850ms", "999ms", "1.0s", "2.5s", "59.9s", "1m 00s", "1m 05s", "60m 00s"]);
  });
});

describe("tallyTrace and tallyLabel", () => {
  it("counts steps, failures, and running calls", () => {
    const tally = tallyTrace([step("a", { status: "ok" }), step("b", { status: "error" }), step("c", { status: "running" }), step("d", { status: "error" }), step("e")]);
    expect(tally).toEqual({ total: 5, errors: 2, running: 1 });
    expect(tallyLabel(tally)).toBe("5 steps · 2 failed · 1 running");
    expect(tallyLabel({ total: 1, errors: 0, running: 0 })).toBe("1 step");
    expect(tallyLabel({ total: 0, errors: 0, running: 0 })).toBe("0 steps");
    expect(tallyLabel({ total: 2, errors: 0, running: 2 })).toBe("2 steps · 2 running");
  });
});

describe("groupTurns", () => {
  it("starts a turn at each prompt and keeps leading steps in a promptless turn", () => {
    const p1 = step("first", { kind: "prompt" });
    const p2 = step("second", { kind: "prompt" });
    expect(groupTurns([step("boot"), step("warm"), p1, step("a"), step("b"), p2, p1])).toEqual([
      { prompt: null, steps: [step("boot"), step("warm")] },
      { prompt: p1, steps: [step("a"), step("b")] },
      { prompt: p2, steps: [] },
      { prompt: p1, steps: [] },
    ]);
    expect(groupTurns([])).toEqual([]);
  });
});

describe("traceFile", () => {
  it("builds a JSON document or JSONL lines named after the title", () => {
    const steps = [step("a"), step("b", { status: "ok" })];
    expect(traceFile("Ship: the Trace!", steps, "json")).toEqual({
      name: "ship-the-trace.json",
      text: `${JSON.stringify({ title: "Ship: the Trace!", steps }, null, 2)}\n`,
      mimeType: "application/json",
    });
    expect(traceFile("  ", steps, "jsonl")).toEqual({
      name: "trace.jsonl",
      text: `${JSON.stringify(steps[0])}\n${JSON.stringify(steps[1])}\n`,
      mimeType: "application/x-ndjson",
    });
    expect(traceFile("x".repeat(80), [], "jsonl")).toEqual({ name: `${"x".repeat(60)}.jsonl`, text: "", mimeType: "application/x-ndjson" });
  });
});

describe("trace client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches the board's trace on the client's board", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ steps: [step("a"), { kind: "nope", title: "x" }], count: 2 }), { status: 200 });
    });
    const client = new DeskClient("http://desk.test", "retry-flow");
    expect(await client.trace()).toBeNull();
    client.online = true;
    expect(await client.trace(5)).toEqual([step("a")]);
    expect(await client.trace()).toEqual([step("a")]);
    expect(urls).toEqual(["http://desk.test/v1/trace?limit=5&board=retry-flow", "http://desk.test/v1/trace?limit=500&board=retry-flow"]);
  });
});
