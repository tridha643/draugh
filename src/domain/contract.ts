import type { DesignLintIssue, LintReport } from "./api.ts";
import type { HeightMode } from "./board.ts";

/**
 * Length and layout contract for agent-written Markdown, diffs, and HTML. Errors block the write with `422`;
 * warnings ride back on the write view. Human writes never reach these checks.
 */
export const CONTRACT_LIMITS = {
  mdMaxLines: 160,
  mdMaxChars: 12_000,
  mdSoftLines: 45,
  mdSoftChars: 2_400,
  mdMaxTableColumns: 5,
  diffMaxLines: 250,
  diffMaxChars: 20_000,
  diffSoftLines: 60,
  diffSoftFiles: 2,
  /** A Mermaid diagram may be this much wider than `frame.w` before it shrinks past readable. */
  mermaidWidthRatio: 1.35,
  mermaidLrSoftEdges: 4,
} as const;

const L = CONTRACT_LIMITS;

const issue = (
  rule: DesignLintIssue["rule"],
  severity: DesignLintIssue["severity"],
  line: number,
  token: string,
  message: string,
  fix: string,
): DesignLintIssue => ({ rule, severity, line, token, message, fix });

const lineCount = (text: string): number => text.split("\n").length;
const nonBlankLines = (text: string): number => text.split("\n").filter((line) => line.trim() !== "").length;

const TABLE_DELIMITER_RE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/;

/** GFM tables wider than the limit, located by their delimiter row (`| --- | :-: |`). */
const wideTables = (lines: ReadonlyArray<string>): ReadonlyArray<DesignLintIssue> =>
  lines.flatMap((raw, index) => {
    const line = raw.trim();
    const columns = TABLE_DELIMITER_RE.test(line) ? (line.match(/-+/g)?.length ?? 0) : 0;
    if (columns <= L.mdMaxTableColumns) return [];
    return [
      issue(
        "md-table-too-wide",
        "error",
        index,
        `${columns} columns`,
        `Table has ${columns} columns; more than ${L.mdMaxTableColumns} wrap unreadably in a card.`,
        `Narrow the table to at most ${L.mdMaxTableColumns} columns, or split it into several tables or cards.`,
      ),
    ];
  });

const markdownLength = (markdown: string): ReadonlyArray<DesignLintIssue> => {
  const lines = lineCount(markdown);
  const chars = markdown.length;
  const size = `${lines} lines / ${chars} chars`;
  if (lines > L.mdMaxLines || chars > L.mdMaxChars) {
    const message = `Markdown is ${size}; the single-card budget is ${L.mdMaxLines} lines / ${L.mdMaxChars} chars.`;
    const fix = "Split the document into focused cards and link them with connect_cards.";
    return [issue("md-too-long", "error", 1, size, message, fix)];
  }
  if (nonBlankLines(markdown) <= L.mdSoftLines && chars <= L.mdSoftChars) return [];
  const message = `Markdown is ${size}; past ${L.mdSoftLines} lines it overflows the 880px card height.`;
  const fix = `Keep one concept per card (at most ${L.mdSoftLines} lines), or split across linked cards.`;
  return [issue("md-soft-length", "warn", 1, size, message, fix)];
};

export const markdownContract = (markdown: string): ReadonlyArray<DesignLintIssue> => [
  ...markdownLength(markdown),
  ...wideTables(markdown.split("\n")),
];

export const diffContract = (patch: string): ReadonlyArray<DesignLintIssue> => {
  const lines = lineCount(patch);
  const files = patch.split("\n").filter((line) => line.startsWith("+++ ")).length;
  const size = `${lines} lines / ${files} files`;
  if (lines > L.diffMaxLines || patch.length > L.diffMaxChars) {
    const message = `Diff is ${size} (${patch.length} chars); the single-card budget is ${L.diffMaxLines} lines / ${L.diffMaxChars} chars.`;
    const fix = "Split it into focused per-file or per-hunk diff cards and link them with connect_cards.";
    return [issue("diff-too-long", "error", 1, size, message, fix)];
  }
  if (lines <= L.diffSoftLines && files <= L.diffSoftFiles) return [];
  const message = `Diff is ${size}; past ${L.diffSoftLines} lines or ${L.diffSoftFiles} files it overflows the 760px card height.`;
  const fix = "Show the key hunks, or put one file per card.";
  return [issue("diff-soft-length", "warn", 1, size, message, fix)];
};

const VIEWPORT_HEIGHT_RE = /(?:min-|max-)?height\s*:[^;}"']*?\d[dsl]?vh\b/gi;
const FIXED_POSITION_RE = /position\s*:\s*fixed\b/gi;

const lineOf = (source: string, index: number): number => lineCount(source.slice(0, index));

const matchesOf = (
  source: string,
  re: RegExp,
  make: (line: number, token: string) => DesignLintIssue,
): ReadonlyArray<DesignLintIssue> => [...source.matchAll(re)].map((m) => make(lineOf(source, m.index), m[0]));

/** `vh` heights feed back into an auto-fit card's own height; `position: fixed` escapes the card entirely. */
export const htmlContract = (source: string, heightMode: HeightMode): ReadonlyArray<DesignLintIssue> => [
  ...(heightMode === "fixed"
    ? []
    : matchesOf(source, VIEWPORT_HEIGHT_RE, (line, token) =>
        issue(
          "no-viewport-height",
          "error",
          line,
          token,
          `\`${token}\` sizes against the card's own height, so an auto-sized card grows without end.`,
          "Let content set the height (natural flow, min-height in px), or pass frame { h, heightMode: 'fixed' }.",
        ),
      )),
  ...matchesOf(source, FIXED_POSITION_RE, (line, token) =>
    issue(
      "no-fixed-position",
      "error",
      line,
      token,
      "`position: fixed` escapes normal flow and clips in cards and 2x PNG captures.",
      "Use flow layout, or position: absolute inside a position: relative container.",
    ),
  ),
];

export interface MermaidFence {
  readonly source: string;
  /** 1-based line of the opening fence. */
  readonly line: number;
}

const MERMAID_FENCE_RE = /^```mermaid[^\n]*\n[\s\S]*?^```/gm;

export const mermaidFences = (markdown: string): ReadonlyArray<MermaidFence> =>
  [...markdown.matchAll(MERMAID_FENCE_RE)].map((m) => ({
    source: m[0].slice(m[0].indexOf("\n") + 1, -3),
    line: lineOf(markdown, m.index),
  }));

const LR_DIRECTION_RE = /^\s*(?:flowchart|graph)\s+(?:LR|RL)\b/;

export const isHorizontalFlowchart = (source: string): boolean => LR_DIRECTION_RE.test(source);

/** Folds findings into a report: counts by severity and each distinct `fix` once as a next step. */
export const contractReport = (ruleset: string, issues: ReadonlyArray<DesignLintIssue>): LintReport => ({
  ruleset,
  errorCount: issues.filter((i) => i.severity === "error").length,
  warnCount: issues.filter((i) => i.severity === "warn").length,
  issues,
  nextSteps: [...new Set(issues.map((i) => i.fix))],
});
