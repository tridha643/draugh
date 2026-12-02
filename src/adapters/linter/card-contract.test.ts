import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { LintTarget } from "../../ports/linter.ts";
import { lintCard, makeDsValidateLinter } from "./card-contract.ts";
import { loadTriSiteRules } from "./ds-validate.ts";

const rules = loadTriSiteRules();
const md = (source: string, frameW = 560): LintTarget => ({
  kind: "md",
  source,
  fileName: "doc.md",
  frameW,
  heightMode: "auto",
});
const fence = (diagram: string): string => `# Flow\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n`;
const LONG_LR =
  "flowchart LR\n A[Alpha node label] --> B[Beta node label] --> C[Gamma node label] --> D[Delta node label] --> E[Epsilon node label]";
const SHORT_LR = "flowchart LR\n A-->B-->C-->D-->E-->F";

describe("adapters/linter/card-contract Mermaid", () => {
  it("accepts a valid top-down diagram with edge labels", () => {
    expect(lintCard(rules, md(fence("flowchart TD\n  A[Start] -->|yes please| B[End]")))).toEqual({
      ruleset: "draugh card contract",
      errorCount: 0,
      warnCount: 0,
      issues: [],
      nextSteps: [],
    });
  });

  it("422s a fence Pele cannot parse with the exact parse error", () => {
    const report = lintCard(rules, md(fence("flowchart TD\n  A -->")));
    expect(report.errorCount).toBe(1);
    expect(report.issues).toEqual([
      {
        rule: "mermaid-syntax",
        severity: "error",
        line: 3,
        token: "flowchart TD",
        message: expect.stringMatching(/^Mermaid block at line 3 does not parse: Parse error on line 2:/),
        fix: "Fix the Mermaid syntax named in the parse error; every ```mermaid fence must render.",
      },
    ]);
    expect(lintCard(rules, md(fence(""))).issues[0]).toMatchObject({
      rule: "mermaid-syntax",
      token: "",
      message: "Mermaid block at line 3 does not parse: No diagram type detected for the given text.",
    });
  });

  it("422s a diagram wider than 1.35x frame.w with the measured width", () => {
    expect(lintCard(rules, md(fence(LONG_LR))).issues).toEqual([
      {
        rule: "mermaid-too-wide",
        severity: "error",
        line: 3,
        token: "1000px",
        message:
          "Mermaid block at line 3 renders 1000px wide; frame.w is 560px (limit 756px), so it shrinks unreadably.",
        fix: "Switch to 'flowchart TD', shorten node/edge labels, or widen frame.w.",
      },
    ]);
    expect(lintCard(rules, md(fence(LONG_LR), 741)).issues).toEqual([]);
    expect(lintCard(rules, md(fence(LONG_LR), 740)).issues[0]).toMatchObject({
      message: expect.stringContaining("frame.w is 740px (limit 999px)"),
    });
  });

  it("warns on left-to-right chains longer than four edges", () => {
    const report = lintCard(rules, md(fence(SHORT_LR)));
    expect(report).toMatchObject({ errorCount: 0, warnCount: 1 });
    expect(report.issues).toEqual([
      {
        rule: "mermaid-wide-lr",
        severity: "warn",
        line: 3,
        token: "5 edges",
        message: "Left-to-right Mermaid block at line 3 has 5 edges; wide LR diagrams shrink inside a card.",
        fix: "Prefer 'flowchart TD' for chains longer than four edges, or widen frame.w.",
      },
    ]);
    expect(lintCard(rules, md(fence("flowchart LR\n A-->B-->C-->D-->E"))).issues).toEqual([]);
    expect(lintCard(rules, md(fence("flowchart LR\n A-->B-->C"))).issues).toEqual([]);
    expect(lintCard(rules, md(fence("flowchart TD\n A-->B-->C-->D-->E-->F"))).issues).toEqual([]);
  });

  it("checks Markdown length alongside every fence", () => {
    const report = lintCard(rules, md(`${"x\n".repeat(200)}${fence(SHORT_LR)}${fence("flowchart TD\n A -->")}`));
    expect(report.issues.map((i) => i.rule)).toEqual(["md-too-long", "mermaid-wide-lr", "mermaid-syntax"]);
    expect(report).toMatchObject({ errorCount: 2, warnCount: 1 });
  });
});

describe("adapters/linter/card-contract lintCard", () => {
  it("merges tri-site ds:validate with the HTML layout contract", () => {
    const source = `<style>\nmain { height: 100vh; color: #123456; }\n.kpi { font-size: 48px; }\n</style><main>x</main>`;
    const target: LintTarget = { kind: "html", source, fileName: "a.html", frameW: 640, heightMode: "auto" };
    const report = lintCard(rules, target);
    expect(report.ruleset).toBe("tri-site-design-system (https://tri-site.vercel.app)");
    expect(report.issues.map((i) => i.rule)).toEqual(["no-viewport-height", "no-raw-color", "require-tabular-nums"]);
    expect(report).toMatchObject({ errorCount: 2, warnCount: 1 });
    expect(report.nextSteps[0]).toContain("heightMode: 'fixed'");
    expect(report.nextSteps.at(-1)).toBe("Call get_design_guide for the full token list, then retry write_card.");
    expect(lintCard(rules, { ...target, heightMode: "fixed" }).issues.map((i) => i.rule)).toEqual([
      "no-raw-color",
      "require-tabular-nums",
    ]);
  });

  it("checks diff length and leaves other kinds alone", () => {
    const diff: LintTarget = {
      kind: "diff",
      source: "+x\n".repeat(300),
      fileName: "d.diff",
      frameW: 680,
      heightMode: "auto",
    };
    expect(lintCard(rules, diff).issues.map((i) => i.rule)).toEqual(["diff-too-long"]);
    expect(lintCard(rules, { ...diff, kind: "shader", fileName: "s.frag" })).toEqual({
      ruleset: "draugh card contract",
      errorCount: 0,
      warnCount: 0,
      issues: [],
      nextSteps: [],
    });
  });

  it("exposes the DesignLinter port shape", () => {
    const linter = makeDsValidateLinter(rules);
    const report = Effect.runSync(linter.lint({ ...md(""), kind: "html", source: `<p style="color:#fff">x</p>` }));
    expect(report.errorCount).toBe(1);
  });
});
