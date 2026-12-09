import { Option, Predicate, Schema } from "effect";
import { parseCardId, type CardId } from "./board.ts";
import { clipText, coerceTraceStep, type TraceStep } from "./trace.ts";

/** Longest step detail a transcript sync sends, so a 2000-step sync stays a few MiB. */
const TRANSCRIPT_DETAIL_CHARS = 1800;
/** Longest tool output appended to its call's detail. */
const TOOL_OUTPUT_CHARS = 1200;

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Unknown),
  tool_use_id: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.Unknown),
  is_error: Schema.optionalKey(Schema.Boolean),
});
type Block = typeof Block.Type;

/** One Claude Code transcript line that carries a chat message; every other line type is skipped. */
const Entry = Schema.Struct({
  timestamp: Schema.optionalKey(Schema.String),
  isMeta: Schema.optionalKey(Schema.Boolean),
  isSidechain: Schema.optionalKey(Schema.Boolean),
  message: Schema.Struct({ role: Schema.String, content: Schema.Unknown }),
});
type Entry = typeof Entry.Type;

const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(Entry));
const decodeBlock = Schema.decodeUnknownOption(Block);

/** Message content as blocks: a bare string is one text block, and malformed blocks are dropped. */
const blocksOf = (content: unknown): ReadonlyArray<Block> => {
  if (Predicate.isString(content)) return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.flatMap((block) => Option.toArray(decodeBlock(block))) : [];
};

const textOf = (blocks: ReadonlyArray<Block>, joiner: string): string =>
  blocks.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join(joiner);

const firstLine = (text: string): string => text.replace(/\n[\s\S]*/, "");

const stamp = (timestamp: string | undefined) => (timestamp === undefined ? {} : { timestamp });

/** A step whose title is the text's first line; the full text is the detail only when it says more. */
const textStep = (kind: "prompt" | "message" | "reasoning", text: string, timestamp: string | undefined) => {
  const title = firstLine(text);
  return {
    kind,
    title,
    ...(text === title ? {} : { detail: clipText(text, TRANSCRIPT_DETAIL_CHARS) }),
    ...stamp(timestamp),
  };
};

const stringField = (input: unknown, key: string): string => {
  const value = Predicate.hasProperty(input, key) ? input[key] : "";
  return Predicate.isString(value) ? value : "";
};

/** The one input field worth showing in a tool step's title. */
const TOOL_TITLE_ARGS: ReadonlyMap<string, string> = new Map([
  ["Read", "file_path"],
  ["Edit", "file_path"],
  ["MultiEdit", "file_path"],
  ["Write", "file_path"],
  ["NotebookEdit", "notebook_path"],
  ["Grep", "pattern"],
  ["Glob", "pattern"],
  ["Bash", "command"],
  ["WebFetch", "url"],
  ["WebSearch", "query"],
  ["Task", "description"],
  ["Agent", "description"],
]);

/** `Read board.ts`, `Bash pnpm check`, or `draugh write_card` for `mcp__draugh__write_card`. */
const titleArg = (name: string, input: unknown): string => {
  const key = TOOL_TITLE_ARGS.get(name);
  if (key === undefined) return "";
  const line = firstLine(stringField(input, key));
  return key.endsWith("_path") ? line.slice(line.lastIndexOf("/") + 1) : line;
};

const toolTitle = (name: string, input: unknown): string => {
  const arg = titleArg(name, input);
  const label = name.startsWith("mcp__") ? name.split("__").slice(1).join(" ") : name;
  return arg === "" ? label : `${label} ${arg}`;
};

/** Draugh MCP tools that act on one card, e.g. `mcp__draugh__write_card`. */
const CARD_TOOL_RE = /__(?:write|read|place|fork|revert)_card$/;

const cardIdOf = (name: string, input: unknown) => {
  const raw = stringField(input, "id") || stringField(input, "cardId");
  const cardId = CARD_TOOL_RE.test(name) ? parseCardId(raw) : null;
  return cardId === null ? {} : { cardId };
};

/** A step before `coerceTraceStep` clips and validates it. */
interface DraftStep {
  readonly kind: string;
  readonly title: string;
  readonly detail?: string;
  readonly timestamp?: string;
  readonly tool?: string;
  readonly status?: string;
  readonly cardId?: CardId;
}

/** A draft step, plus the `tool_use` id its `tool_result` will name. */
interface Draft {
  readonly callId?: string | undefined;
  readonly step: DraftStep;
}

const sayDraft = (
  kind: "message" | "reasoning",
  text: string | undefined,
  timestamp: string | undefined,
): ReadonlyArray<Draft> => {
  const said = (text ?? "").trim();
  return said === "" ? [] : [{ step: textStep(kind, said, timestamp) }];
};

/** `TodoWrite` is bookkeeping noise, not work. */
const toolDraft = (block: Block, timestamp: string | undefined): ReadonlyArray<Draft> => {
  const name = block.name ?? "";
  if (name === "" || name === "TodoWrite") return [];
  const step = {
    kind: "tool",
    title: toolTitle(name, block.input),
    detail: clipText(JSON.stringify(block.input ?? {}), TRANSCRIPT_DETAIL_CHARS),
    tool: name,
    status: "running",
    ...stamp(timestamp),
    ...cardIdOf(name, block.input),
  };
  return [{ callId: block.id, step }];
};

const ASSISTANT_DRAFTS: ReadonlyMap<string, (block: Block, timestamp: string | undefined) => ReadonlyArray<Draft>> =
  new Map([
    ["text", (block: Block, timestamp: string | undefined) => sayDraft("message", block.text, timestamp)],
    ["thinking", (block: Block, timestamp: string | undefined) => sayDraft("reasoning", block.thinking, timestamp)],
    ["tool_use", toolDraft],
  ]);

const assistantDrafts = (blocks: ReadonlyArray<Block>, timestamp: string | undefined): ReadonlyArray<Draft> =>
  blocks.flatMap((block) => ASSISTANT_DRAFTS.get(block.type)?.(block, timestamp) ?? []);

/**
 * Text the human typed. A user entry that only returns a `tool_result`, or whose text starts with `<` (a
 * slash-command wrapper or system reminder), is not a prompt.
 */
const promptDrafts = (blocks: ReadonlyArray<Block>, timestamp: string | undefined): ReadonlyArray<Draft> => {
  const text = blocks.some((block) => block.type === "tool_result") ? "" : textOf(blocks, "\n").trim();
  return text === "" || text.startsWith("<") ? [] : [{ step: textStep("prompt", text, timestamp) }];
};

const DRAFTS_BY_ROLE: ReadonlyMap<string, typeof assistantDrafts> = new Map([
  ["user", promptDrafts],
  ["assistant", assistantDrafts],
]);

const entryDrafts = (entry: Entry): ReadonlyArray<Draft> =>
  DRAFTS_BY_ROLE.get(entry.message.role)?.(blocksOf(entry.message.content), entry.timestamp) ?? [];

interface ToolResult {
  readonly output: string;
  readonly failed: boolean;
  readonly timestamp: string | undefined;
}

const entryResults = (entry: Entry): ReadonlyArray<readonly [string | undefined, ToolResult]> =>
  blocksOf(entry.message.content).flatMap((block) =>
    block.type === "tool_result"
      ? [
          [
            block.tool_use_id,
            {
              output: textOf(blocksOf(block.content), ""),
              failed: block.is_error === true,
              timestamp: entry.timestamp,
            },
          ] as const,
        ]
      : [],
  );

/** Elapsed time when both ends carry a parseable timestamp; `NaN` fails the comparison. */
const durationOf = (start: string | undefined, end: string | undefined) => {
  const durationMs = Date.parse(String(end)) - Date.parse(String(start));
  return durationMs >= 0 ? { durationMs } : {};
};

/** The call's step with its result folded in: final status, the output under the input, and the elapsed time. */
const settle = ({ step }: Draft, result: ToolResult) => {
  const output = clipText(result.output.trim(), TOOL_OUTPUT_CHARS);
  return {
    ...step,
    status: result.failed ? "error" : "ok",
    ...(output === "" ? {} : { detail: clipText(`${step.detail}\n\n→ ${output}`, TRANSCRIPT_DETAIL_CHARS) }),
    ...durationOf(step.timestamp, result.timestamp),
  };
};

/**
 * A Claude Code JSONL transcript as concise trace steps: the human's prompts, the agent's replies and
 * reasoning, and each tool call paired with its result. Meta and sidechain (subagent) entries, `TodoWrite`
 * calls, and unparseable lines (a partial last line) are skipped.
 */
export const parseClaudeTranscript = (text: string): ReadonlyArray<TraceStep> => {
  const entries = text
    .split("\n")
    .flatMap((line) => Option.toArray(decodeEntry(line)))
    .filter((entry) => entry.isMeta !== true && entry.isSidechain !== true);
  const results = new Map(entries.flatMap(entryResults));
  return entries.flatMap(entryDrafts).flatMap((draft) => {
    const result = draft.callId === undefined ? undefined : results.get(draft.callId);
    return coerceTraceStep(result === undefined ? draft.step : settle(draft, result));
  });
};
