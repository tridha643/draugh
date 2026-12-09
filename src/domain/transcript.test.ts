import { describe, expect, it } from "vitest";
import { parseClaudeTranscript } from "./transcript.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-01T00:00:02.500Z";

const line = (role: string, content: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: role, timestamp: T0, message: { role, content }, ...extra });
const user = (content: unknown, extra?: Record<string, unknown>) => line("user", content, extra);
const assistant = (content: unknown, extra?: Record<string, unknown>) => line("assistant", content, extra);
const toolUse = (id: string | undefined, name: string, input?: unknown) => ({ type: "tool_use", id, name, input });
const toolResult = (id: string | undefined, content: unknown, extra: Record<string, unknown> = {}) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...extra,
});
const parse = (...lines: ReadonlyArray<string>) => parseClaudeTranscript(lines.join("\n"));
const titles = (...lines: ReadonlyArray<string>) => parse(...lines).map((step) => step.title);

describe("domain/transcript prompts and replies", () => {
  it("turns human text into prompt steps, with a detail only when the text has more than one line", () => {
    expect(
      parse(
        user("  fix the bug  "),
        user([
          { type: "text", text: "one" },
          { type: "text", text: "two" },
        ]),
      ),
    ).toEqual([
      { kind: "prompt", title: "fix the bug", timestamp: T0 },
      { kind: "prompt", title: "one", detail: "one\ntwo", timestamp: T0 },
    ]);
  });

  it("skips user entries that are not typed prompts", () => {
    expect(
      titles(
        user("<command-name>/clear</command-name>"),
        user("   "),
        user([{ type: "text" }]),
        user([toolResult("t1", "out"), { type: "text", text: "not a prompt" }]),
        user("meta", { isMeta: true }),
        user("side", { isSidechain: true }),
        user("kept", { isMeta: false, isSidechain: false }),
        line("system", "note"),
        user(7),
        user([7, { text: "no type" }]),
        "{not json",
        JSON.stringify({ type: "summary", summary: "x" }),
      ),
    ).toEqual(["kept"]);
  });

  it("turns assistant text and thinking into message and reasoning steps", () => {
    const steps = parse(
      assistant([
        { type: "thinking", thinking: " weigh it\nmore " },
        { type: "text", text: " Done. " },
        { type: "text", text: "  " },
        { type: "text" },
        { type: "thinking" },
        { type: "image" },
      ]),
      assistant("plain reply", { timestamp: undefined }),
    );
    expect(steps).toEqual([
      { kind: "reasoning", title: "weigh it", detail: "weigh it\nmore", timestamp: T0 },
      { kind: "message", title: "Done.", timestamp: T0 },
      { kind: "message", title: "plain reply" },
    ]);
  });

  it("clips long text to 240 title chars and 1800 detail chars", () => {
    const [long] = parse(user(`${"a".repeat(241)}\n${"b".repeat(1558)}`));
    expect(long?.title).toBe(`${"a".repeat(239)}…`);
    expect(long?.detail).toHaveLength(1800);
    expect(long?.detail?.endsWith("b")).toBe(true);
    const [longer] = parse(user(`a\n${"b".repeat(1799)}`));
    expect(longer?.detail).toBe(`a\n${"b".repeat(1797)}…`);
  });
});

describe("domain/transcript tool steps", () => {
  it("titles each tool by its most telling argument", () => {
    const calls: ReadonlyArray<readonly [string, unknown, string]> = [
      ["Read", { file_path: "/repo/src/board.ts" }, "Read board.ts"],
      ["Edit", { file_path: "/repo/a.ts" }, "Edit a.ts"],
      ["MultiEdit", { file_path: "b.ts" }, "MultiEdit b.ts"],
      ["Write", { file_path: "/x/c.ts" }, "Write c.ts"],
      ["NotebookEdit", { notebook_path: "/x/n.ipynb" }, "NotebookEdit n.ipynb"],
      ["Grep", { pattern: "src/trace" }, "Grep src/trace"],
      ["Glob", { pattern: "**/*.ts" }, "Glob **/*.ts"],
      ["Bash", { command: "pnpm check\necho done" }, "Bash pnpm check"],
      ["WebFetch", { url: "https://x.dev/a" }, "WebFetch https://x.dev/a"],
      ["WebSearch", { query: "effect schema" }, "WebSearch effect schema"],
      ["Task", { description: "scan repo" }, "Task scan repo"],
      ["Agent", { description: "review" }, "Agent review"],
      ["Read", { file_path: 7 }, "Read"],
      ["Read", {}, "Read"],
      ["Read", undefined, "Read"],
      ["Custom", { command: "x", file_path: "y" }, "Custom"],
      ["mcp__draugh__write_card", { id: "plan" }, "draugh write_card"],
      ["mcp__a__b__c", {}, "a b c"],
      ["xmcp__a", {}, "xmcp__a"],
    ];
    expect(titles(assistant(calls.map(([name, input]) => toolUse("t", name, input))))).toEqual(
      calls.map(([, , title]) => title),
    );
  });

  it("emits running tool steps with the input as detail and skips bookkeeping", () => {
    expect(
      parse(
        assistant([
          toolUse("t1", "Bash", { command: "ls" }),
          toolUse("t2", "TodoWrite", { todos: [] }),
          { type: "tool_use", id: "t3" },
          { type: "tool_use", id: "t4", name: "" },
          toolUse("t5", "Noop"),
        ]),
      ),
    ).toEqual([
      { kind: "tool", title: "Bash ls", detail: '{"command":"ls"}', tool: "Bash", status: "running", timestamp: T0 },
      { kind: "tool", title: "Noop", detail: "{}", tool: "Noop", status: "running", timestamp: T0 },
    ]);
  });

  it("links card tools to the card they touch", () => {
    const calls: ReadonlyArray<readonly [string, unknown, string | undefined]> = [
      ["mcp__draugh__write_card", { id: "plan" }, "plan"],
      ["mcp__draugh__read_card", { cardId: "notes" }, "notes"],
      ["mcp__draugh__place_card", { id: "a", cardId: "b" }, "a"],
      ["mcp__draugh__fork_card", { id: "src" }, "src"],
      ["mcp__draugh__revert_card", { id: "old" }, "old"],
      ["mcp__draugh__write_card", { id: "Not A Card" }, undefined],
      ["mcp__draugh__write_card", {}, undefined],
      ["mcp__draugh__write_card", { id: 7 }, undefined],
      ["mcp__draugh__write_cards", { id: "plan" }, undefined],
      ["mcp__draugh__delete_card", { id: "plan" }, undefined],
      ["write_card", { id: "plan" }, undefined],
      ["Read", { id: "plan" }, undefined],
    ];
    expect(
      parse(assistant(calls.map(([name, input]) => toolUse("t", name, input)))).map((step) => step.cardId),
    ).toEqual(calls.map(([, , cardId]) => cardId));
  });

  it("settles a call with its result: status, output, and elapsed time", () => {
    const steps = parse(
      assistant([toolUse("t1", "Bash", { command: "ls" }), toolUse("t2", "Bash", { command: "boom" })]),
      user(
        [
          toolResult("t1", [{ type: "text", text: " a.ts" }, { type: "text", text: "b.ts \n" }, { type: "image" }]),
          toolResult("t2", "exit 1", { is_error: true }),
        ],
        { timestamp: T1 },
      ),
    );
    expect(steps).toEqual([
      {
        kind: "tool",
        title: "Bash ls",
        detail: '{"command":"ls"}\n\n→ a.tsb.ts',
        tool: "Bash",
        status: "ok",
        timestamp: T0,
        durationMs: 2500,
      },
      {
        kind: "tool",
        title: "Bash boom",
        detail: '{"command":"boom"}\n\n→ exit 1',
        tool: "Bash",
        status: "error",
        timestamp: T0,
        durationMs: 2500,
      },
    ]);
  });

  it("keeps the input alone for empty output and omits a duration it cannot measure", () => {
    const call = assistant([toolUse("t1", "Bash", { command: "ls" })]);
    const settled = (result: string) => parse(call, result)[0];
    expect(settled(user([toolResult("t1", "  ", { is_error: false })]))).toEqual({
      kind: "tool",
      title: "Bash ls",
      detail: '{"command":"ls"}',
      tool: "Bash",
      status: "ok",
      timestamp: T0,
      durationMs: 0,
    });
    expect(settled(user([toolResult("t1", 7)], { timestamp: "later" }))).toMatchObject({
      status: "ok",
      detail: '{"command":"ls"}',
    });
    expect(settled(user([toolResult("t1", "x")], { timestamp: "later" }))).not.toHaveProperty("durationMs");
    expect(settled(user([toolResult("t1", "x")], { timestamp: undefined }))).not.toHaveProperty("durationMs");
    expect(settled(user([toolResult("t1", "x")], { timestamp: "2025-12-31T23:59:59.000Z" }))).not.toHaveProperty(
      "durationMs",
    );
    const untimed = parse(
      assistant([toolUse("t1", "Bash", {})], { timestamp: undefined }),
      user([toolResult("t1", "x")]),
    );
    expect(untimed).toEqual([{ kind: "tool", title: "Bash", detail: "{}\n\n→ x", tool: "Bash", status: "ok" }]);
  });

  it("leaves a call running when no tool_result names it", () => {
    const statuses = (...lines: ReadonlyArray<string>) => parse(...lines).map((step) => step.status);
    expect(statuses(assistant([toolUse("t1", "Bash", {})]), user([toolResult("t2", "x")]))).toEqual(["running"]);
    expect(statuses(assistant([toolUse(undefined, "Bash", {})]), user([toolResult(undefined, "x")]))).toEqual([
      "running",
    ]);
    expect(
      statuses(assistant([toolUse("t1", "Bash", {})]), user([{ type: "text", text: "x", tool_use_id: "t1" }])),
    ).toEqual(["running", undefined]);
    expect(statuses(assistant("hi"), user([toolResult(undefined, "x")]))).toEqual([undefined]);
    expect(
      statuses(assistant([toolUse("t1", "Bash", {})]), user([toolResult("t1", "x")], { isSidechain: true })),
    ).toEqual(["running"]);
  });

  it("clips tool output to 1200 chars and the whole detail to 1800", () => {
    const call = assistant([toolUse("t1", "Bash", {})]);
    const detail = (output: string) => parse(call, user([toolResult("t1", output)]))[0]?.detail;
    expect(detail("o".repeat(1200))).toBe(`{}\n\n→ ${"o".repeat(1200)}`);
    expect(detail("o".repeat(1201))).toBe(`{}\n\n→ ${"o".repeat(1199)}…`);
    const big = { command: "c".repeat(1900) };
    const [running] = parse(assistant([toolUse("t1", "Bash", big)]));
    expect(running?.detail).toHaveLength(1800);
    expect(running?.detail?.endsWith("…")).toBe(true);
    const wide = { command: "c".repeat(700) };
    const [settled] = parse(assistant([toolUse("t1", "Bash", wide)]), user([toolResult("t1", "o".repeat(1200))]));
    expect(settled?.detail).toHaveLength(1800);
    expect(settled?.detail?.endsWith("o…")).toBe(true);
  });
});
