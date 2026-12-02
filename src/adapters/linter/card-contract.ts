import { Effect } from "effect";
import { render as renderMermaid } from "pele";
import type { DesignLintIssue, LintReport } from "../../domain/api.ts";
import {
  CONTRACT_LIMITS,
  contractReport,
  diffContract,
  htmlContract,
  isHorizontalFlowchart,
  markdownContract,
  mermaidFences,
  type MermaidFence,
} from "../../domain/contract.ts";
import type { DesignLinterShape, LintTarget } from "../../ports/linter.ts";
import { CARD_FONT } from "../http/rich-card.ts";
import { validateDesign, type TriSiteRules } from "./ds-validate.ts";

const CONTRACT_RULESET = "draugh card contract";
const PELE_EDGE_RE = /class="pele-edge"/g;

const syntaxIssue = (fence: MermaidFence, cause: unknown): DesignLintIssue => ({
  rule: "mermaid-syntax",
  severity: "error",
  line: fence.line,
  token: fence.source.replace(/\n[\s\S]*/, ""),
  message: `Mermaid block at line ${fence.line} does not parse: ${cause instanceof Error ? cause.message : String(cause)}`,
  fix: "Fix the Mermaid syntax named in the parse error; every ```mermaid fence must render.",
});

const widthIssues = (fence: MermaidFence, width: number, frameW: number): ReadonlyArray<DesignLintIssue> => {
  const limit = Math.round(frameW * CONTRACT_LIMITS.mermaidWidthRatio);
  if (width <= limit) return [];
  return [
    {
      rule: "mermaid-too-wide",
      severity: "error",
      line: fence.line,
      token: `${Math.round(width)}px`,
      message: `Mermaid block at line ${fence.line} renders ${Math.round(width)}px wide; frame.w is ${frameW}px (limit ${limit}px), so it shrinks unreadably.`,
      fix: "Switch to 'flowchart TD', shorten node/edge labels, or widen frame.w.",
    },
  ];
};

const directionIssues = (fence: MermaidFence, svg: string): ReadonlyArray<DesignLintIssue> => {
  const edges = svg.match(PELE_EDGE_RE)?.length ?? 0;
  if (!isHorizontalFlowchart(fence.source) || edges <= CONTRACT_LIMITS.mermaidLrSoftEdges) return [];
  return [
    {
      rule: "mermaid-wide-lr",
      severity: "warn",
      line: fence.line,
      token: `${edges} edges`,
      message: `Left-to-right Mermaid block at line ${fence.line} has ${edges} edges; wide LR diagrams shrink inside a card.`,
      fix: "Prefer 'flowchart TD' for chains longer than four edges, or widen frame.w.",
    },
  ];
};

/** Renders a fence through Pele exactly as `/s/:id` will, then checks it parses and fits the card. */
const mermaidIssues = (fence: MermaidFence, frameW: number): ReadonlyArray<DesignLintIssue> => {
  try {
    const { svg, width } = renderMermaid(fence.source, { fontFamily: CARD_FONT });
    return [...widthIssues(fence, width, frameW), ...directionIssues(fence, svg)];
  } catch (cause) {
    return [syntaxIssue(fence, cause)];
  }
};

const markdownReport = (target: LintTarget): LintReport =>
  contractReport(CONTRACT_RULESET, [
    ...markdownContract(target.source),
    ...mermaidFences(target.source).flatMap((fence) => mermaidIssues(fence, target.frameW)),
  ]);

const htmlReport = (rules: TriSiteRules, target: LintTarget): LintReport => {
  const design = validateDesign(rules, target.source, target.fileName);
  const layout = contractReport(CONTRACT_RULESET, htmlContract(target.source, target.heightMode));
  return {
    ruleset: design.ruleset,
    errorCount: design.errorCount + layout.errorCount,
    // The layout rules only ever error.
    warnCount: design.warnCount,
    issues: [...layout.issues, ...design.issues],
    nextSteps: [...layout.nextSteps, ...design.nextSteps],
  };
};

/** Every agent card write: tri-site `ds:validate` plus layout rules for HTML, length and Mermaid for Markdown, length for diffs. */
export const lintCard = (rules: TriSiteRules, target: LintTarget): LintReport => {
  if (target.kind === "html") return htmlReport(rules, target);
  if (target.kind === "md") return markdownReport(target);
  return contractReport(CONTRACT_RULESET, target.kind === "diff" ? diffContract(target.source) : []);
};

export const makeDsValidateLinter = (rules: TriSiteRules): DesignLinterShape => ({
  lint: (target) => Effect.sync(() => lintCard(rules, target)),
});
