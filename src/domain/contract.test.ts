import { describe, expect, it } from "vitest";
import {
  CONTRACT_LIMITS,
  contractReport,
  diffContract,
  htmlContract,
  isHorizontalFlowchart,
  markdownContract,
  mermaidFences,
} from "./contract.ts";

const lines = (count: number, text = "x"): string => Array.from({ length: count }, () => text).join("\n");
const rules = (issues: ReadonlyArray<{ readonly rule: string }>) => issues.map((i) => i.rule);

describe("domain/contract limits", () => {
  it("pins the budgets the guide documents", () => {
    expect(CONTRACT_LIMITS).toEqual({
      mdMaxLines: 160,
      mdMaxChars: 12_000,
      mdSoftLines: 45,
      mdSoftChars: 2_400,
      mdMaxTableColumns: 5,
      diffMaxLines: 250,
      diffMaxChars: 20_000,
      diffSoftLines: 60,
      diffSoftFiles: 2,
      mermaidWidthRatio: 1.35,
      mermaidLrSoftEdges: 4,
    });
  });
});

describe("domain/contract markdownContract", () => {
  it("errors past 160 lines or 12,000 chars with an actionable fix", () => {
    expect(markdownContract(lines(161))).toEqual([
      {
        rule: "md-too-long",
        severity: "error",
        line: 1,
        token: "161 lines / 321 chars",
        message: "Markdown is 161 lines / 321 chars; the single-card budget is 160 lines / 12000 chars.",
        fix: "Split the document into focused cards and link them with connect_cards.",
      },
    ]);
    expect(rules(markdownContract(lines(160, "")))).toEqual([]);
    expect(rules(markdownContract("y".repeat(12_001)))).toEqual(["md-too-long"]);
    expect(rules(markdownContract(`${"y".repeat(11_999)}\n`))).toEqual(["md-soft-length"]);
  });

  it("warns past 45 non-blank lines or 2,400 chars", () => {
    expect(markdownContract(lines(46))).toEqual([
      {
        rule: "md-soft-length",
        severity: "warn",
        line: 1,
        token: "46 lines / 91 chars",
        message: "Markdown is 46 lines / 91 chars; past 45 lines it overflows the 880px card height.",
        fix: "Keep one concept per card (at most 45 lines), or split across linked cards.",
      },
    ]);
    expect(markdownContract(lines(45))).toEqual([]);
    expect(markdownContract(`${lines(45)}\n\n  \n`)).toEqual([]);
    expect(markdownContract("y".repeat(2_400))).toEqual([]);
    expect(rules(markdownContract("y".repeat(2_401)))).toEqual(["md-soft-length"]);
  });

  it("errors on GFM tables wider than five columns, at the header row", () => {
    const wide = "intro\n| a | b | c | d | e | f |\n| --- | :-- | --: | :-: | - | - |\n| 1 | 2 | 3 | 4 | 5 | 6 |";
    expect(markdownContract(wide)).toEqual([
      {
        rule: "md-table-too-wide",
        severity: "error",
        line: 2,
        token: "6 columns",
        message: "Table has 6 columns; more than 5 wrap unreadably in a card.",
        fix: "Narrow the table to at most 5 columns, or split it into several tables or cards.",
      },
    ]);
    expect(rules(markdownContract("a|b|c|d|e|f\n---|---|---|---|---|---"))).toEqual(["md-table-too-wide"]);
    expect(markdownContract("| a | b | c | d | e |\n|---|---|---|---|---|")).toEqual([]);
    expect(markdownContract("text\n\n---\n\n- - -\n\na-b-c-d-e-f-g")).toEqual([]);
    expect(markdownContract("note | - | - | - | - | - | - |")).toEqual([]);
    expect(markdownContract("| - | - | - | - | - | - | trailing words")).toEqual([]);
  });
});

describe("domain/contract diffContract", () => {
  it("errors past 250 lines or 20,000 chars", () => {
    expect(diffContract(lines(251, "+x"))).toEqual([
      {
        rule: "diff-too-long",
        severity: "error",
        line: 1,
        token: "251 lines / 0 files",
        message: "Diff is 251 lines / 0 files (752 chars); the single-card budget is 250 lines / 20000 chars.",
        fix: "Split it into focused per-file or per-hunk diff cards and link them with connect_cards.",
      },
    ]);
    expect(rules(diffContract(lines(250, "+x")))).toEqual(["diff-soft-length"]);
    expect(rules(diffContract("+".repeat(20_001)))).toEqual(["diff-too-long"]);
    expect(diffContract("+".repeat(20_000))).toEqual([]);
  });

  it("warns past 60 lines or two files", () => {
    const file = (name: string) => `--- a/${name}\n+++ b/${name}\n+x`;
    expect(diffContract([file("a"), file("b"), file("c")].join("\n"))).toEqual([
      {
        rule: "diff-soft-length",
        severity: "warn",
        line: 1,
        token: "9 lines / 3 files",
        message: "Diff is 9 lines / 3 files; past 60 lines or 2 files it overflows the 760px card height.",
        fix: "Show the key hunks, or put one file per card.",
      },
    ]);
    expect(diffContract([file("a"), file("b")].join("\n"))).toEqual([]);
    expect(diffContract(lines(60, "+x"))).toEqual([]);
    expect(rules(diffContract(lines(61, "+x")))).toEqual(["diff-soft-length"]);
  });
});

describe("domain/contract htmlContract", () => {
  it("rejects viewport heights on auto-sized cards only", () => {
    const source =
      "<style>\nmain { height: 100vh; }\n.a { min-height: calc(100dvh - 8px) }\n.b{max-height:50svh}\n</style>";
    expect(htmlContract(source, "auto")).toEqual([
      {
        rule: "no-viewport-height",
        severity: "error",
        line: 2,
        token: "height: 100vh",
        message: "`height: 100vh` sizes against the card's own height, so an auto-sized card grows without end.",
        fix: "Let content set the height (natural flow, min-height in px), or pass frame { h, heightMode: 'fixed' }.",
      },
      expect.objectContaining({ line: 3, token: "min-height: calc(100dvh" }),
      expect.objectContaining({ line: 4, token: "max-height:50svh" }),
    ]);
    expect(htmlContract(source, "fixed")).toEqual([]);
    expect(htmlContract("<style>main { width: 100vw; height: 100%; }</style>", "auto")).toEqual([]);
    expect(rules(htmlContract(`<div style="HEIGHT: 40lvh">`, "auto"))).toEqual(["no-viewport-height"]);
    expect(rules(htmlContract(`<div style="height  :50vh">`, "auto"))).toEqual(["no-viewport-height"]);
  });

  it("rejects position: fixed at any height mode", () => {
    expect(htmlContract("<p>x</p>\n<nav style='position : FIXED; top: 0'>", "fixed")).toEqual([
      {
        rule: "no-fixed-position",
        severity: "error",
        line: 2,
        token: "position : FIXED",
        message: "`position: fixed` escapes normal flow and clips in cards and 2x PNG captures.",
        fix: "Use flow layout, or position: absolute inside a position: relative container.",
      },
    ]);
    expect(htmlContract("<style>.a { position: sticky } .b { position: fixedish }</style>", "auto")).toEqual([]);
  });
});

describe("domain/contract Mermaid helpers", () => {
  it("finds each ```mermaid fence with the line it opens on", () => {
    const md =
      "# Title\n```mermaid\nflowchart TD\n  A --> B\n```\n```ts\nconst a = 1;\n```\n```mermaid title\ngraph LR\n```";
    expect(mermaidFences(md)).toEqual([
      { source: "flowchart TD\n  A --> B\n", line: 2 },
      { source: "graph LR\n", line: 9 },
    ]);
    expect(mermaidFences("text ```mermaid\nA\n```")).toEqual([]);
  });

  it("spots left-to-right flowcharts", () => {
    expect(["flowchart LR\nA-->B", "  graph RL", "graph LR;"].map(isHorizontalFlowchart)).toEqual([true, true, true]);
    expect(["flowchart TD", "flowchart LRX", "sequenceDiagram", "%% flowchart LR"].map(isHorizontalFlowchart)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("domain/contract contractReport", () => {
  it("counts findings by severity and lists each distinct fix once", () => {
    const issue = (severity: "error" | "warn", fix: string) =>
      ({ rule: "md-too-long", severity, line: 1, token: "t", message: "m", fix }) as const;
    const issues = [issue("error", "a"), issue("warn", "b"), issue("error", "a")];
    expect(contractReport("set", issues)).toEqual({
      ruleset: "set",
      errorCount: 2,
      warnCount: 1,
      issues,
      nextSteps: ["a", "b"],
    });
  });
});
