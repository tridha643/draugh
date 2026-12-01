import { readFileSync } from "node:fs";
import { Effect, Schema } from "effect";
import type { DesignLintIssue, LintReport } from "../../domain/api.ts";
import type { DesignLinterShape } from "../../ports/linter.ts";

const TriSiteRulesSchema = Schema.Struct({
  name: Schema.String,
  source: Schema.String,
  tokens: Schema.Struct({
    colors: Schema.Record(Schema.String, Schema.String),
    spacing: Schema.Struct({ allowedPx: Schema.Array(Schema.Number) }),
  }),
  rules: Schema.Struct({
    "limit-per-view": Schema.Struct({ maxPrimaryActions: Schema.Number }),
    "crisp-frame-radius": Schema.Struct({ maxFrameRadiusPx: Schema.Number }),
  }),
});

/** The slice of `rules/tri-site.rules.json` the linter reads. */
export type TriSiteRules = typeof TriSiteRulesSchema.Type;

const DEFAULT_RULES_PATH = new URL("../../../rules/tri-site.rules.json", import.meta.url);

export const loadTriSiteRules = (path: string | URL = DEFAULT_RULES_PATH): TriSiteRules =>
  Schema.decodeUnknownSync(Schema.fromJsonString(TriSiteRulesSchema))(readFileSync(path, "utf8"));

/** Radii from this size up are pill/circle shapes, not bubbly frames. */
const PILL_RADIUS_PX = 90;
/** Spacing above this size is a layout width, not rhythm. */
const MAX_RHYTHM_PX = 99;

interface CompiledRules {
  readonly ruleset: string;
  readonly tokenByHex: ReadonlyMap<string, string>;
  readonly allowedSpacing: ReadonlySet<number>;
  readonly maxPrimaryActions: number;
  readonly maxFrameRadiusPx: number;
}

const compiledRulesCache = new WeakMap<TriSiteRules, CompiledRules>();

const compileRules = (rules: TriSiteRules): CompiledRules => {
  const cached = compiledRulesCache.get(rules);
  if (cached !== undefined) return cached;
  const compiled: CompiledRules = {
    ruleset: `${rules.name} (${rules.source})`,
    tokenByHex: new Map(Object.entries(rules.tokens.colors).map(([tok, hex]) => [hex.toLowerCase(), tok])),
    allowedSpacing: new Set(rules.tokens.spacing.allowedPx),
    maxPrimaryActions: rules.rules["limit-per-view"].maxPrimaryActions,
    maxFrameRadiusPx: rules.rules["crisp-frame-radius"].maxFrameRadiusPx,
  };
  compiledRulesCache.set(rules, compiled);
  return compiled;
};

interface CssBlock {
  readonly text: string;
  readonly offset: number;
  readonly isInline: boolean;
}

interface LintContext {
  readonly compiled: CompiledRules;
  readonly source: string;
  readonly markup: string;
  readonly css: ReadonlyArray<CssBlock>;
  readonly isStylesheet: boolean;
  readonly lineAt: (index: number) => number;
}

type Finding = Omit<DesignLintIssue, "severity">;

const buildLineStarts = (text: string): ReadonlyArray<number> => {
  const starts: number[] = [0];
  let pos = text.indexOf("\n");
  while (pos !== -1) {
    starts.push(pos + 1);
    pos = text.indexOf("\n", pos + 1);
  }
  return starts;
};

const makeLineLookup = (source: string): ((index: number) => number) => {
  let starts: ReadonlyArray<number> | null = null;
  return (index: number): number => {
    starts ??= buildLineStarts(source);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
};

const blankOut = (text: string): string => text.replace(/[^\n]/g, " ");

const lineAround = (text: string, index: number): string => {
  const start = text.lastIndexOf("\n", index) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? text.length : end);
};

const SCRIPT_HINT_RE = /<script\b/i;
const SCRIPT_TAG_RE = /<script\b[^>]*>[\s\S]*?<\/script>/gi;

/** Matches `<style>` bodies and `style="..."` / `style='...'` values without variable-length lookbehinds. */
const CSS_SOURCE_RE = /(<style\b[^>]*>)([\s\S]*?)<\/style>|(\bstyle\s*=\s*")([^"]*)"|(\bstyle\s*=\s*')([^']*)'/gi;

const blockFromMatch = (m: RegExpExecArray): CssBlock => {
  if (m[1] !== undefined) return { text: m[2] ?? "", offset: m.index + m[1].length, isInline: false };
  if (m[3] !== undefined) return { text: m[4] ?? "", offset: m.index + m[3].length, isInline: true };
  return { text: m[6] ?? "", offset: m.index + (m[5]?.length ?? 0), isInline: true };
};

const extractCssBlocks = (markup: string): ReadonlyArray<CssBlock> => {
  const blocks: CssBlock[] = [];
  CSS_SOURCE_RE.lastIndex = 0;
  let m = CSS_SOURCE_RE.exec(markup);
  while (m !== null) {
    blocks.push(blockFromMatch(m));
    m = CSS_SOURCE_RE.exec(markup);
  }
  return blocks;
};

const TOKEN_BLOCK_RE = /(?::root|\[data-theme[^\]]*\]|\.dark)\s*\{[^}]*\}/g;
const HEX_COLOR_RE = /#[0-9a-f]{3,8}\b/gi;
const MASK_OR_DATA_RE = /mask-image|data:image/i;

/** Token definitions (`:root`, `[data-theme]`, `.dark`) may hold raw hex; blank them, keeping offsets. */
const stripTokenBlocks = (block: CssBlock): string => {
  if (block.isInline || !block.text.includes("{")) return block.text;
  TOKEN_BLOCK_RE.lastIndex = 0;
  return block.text.replace(TOKEN_BLOCK_RE, blankOut);
};

const noRawColorBlock = (ctx: LintContext, block: CssBlock, out: Finding[]): void => {
  if (!block.text.includes("#")) return;
  const text = stripTokenBlocks(block);
  if (!text.includes("#")) return;
  HEX_COLOR_RE.lastIndex = 0;
  let m = HEX_COLOR_RE.exec(text);
  while (m !== null) {
    if (!MASK_OR_DATA_RE.test(lineAround(text, m.index))) {
      const hex = m[0];
      const token = ctx.compiled.tokenByHex.get(hex.toLowerCase());
      const suggestion = token === undefined ? "var(--night | --ink | --soft | --rule | --blue)" : `var(${token})`;
      out.push({
        rule: "no-raw-color",
        line: ctx.lineAt(block.offset + m.index),
        token: hex,
        message: `Raw hex ${hex} bypasses the tri-site token palette. Replace with ${suggestion}.`,
      });
    }
    m = HEX_COLOR_RE.exec(text);
  }
};

const noRawColor = (ctx: LintContext): ReadonlyArray<Finding> => {
  const out: Finding[] = [];
  for (const block of ctx.css) noRawColorBlock(ctx, block, out);
  return out;
};

const MONO_FAMILY_RE = /--mono|IBM Plex Mono|Geist Mono/i;
const FONT_WEIGHT_RE = /font-weight\s*:\s*(600|700|800|900|bold)\b/gi;

const noBoldHeadingsBlock = (ctx: LintContext, block: CssBlock, out: Finding[]): void => {
  FONT_WEIGHT_RE.lastIndex = 0;
  let m = FONT_WEIGHT_RE.exec(block.text);
  while (m !== null) {
    const weight = m[1] ?? "";
    const valueOffset = m.index + m[0].length - weight.length;
    if (weight !== "600" || !MONO_FAMILY_RE.test(lineAround(block.text, valueOffset))) {
      out.push({
        rule: "no-bold-headings",
        line: ctx.lineAt(block.offset + valueOffset),
        token: `font-weight: ${weight}`,
        message: `Weight "${weight}" violates tri-site typography (serif 400, sans 400-500). Use scale or 500 instead.`,
      });
    }
    m = FONT_WEIGHT_RE.exec(block.text);
  }
};

const noBoldHeadings = (ctx: LintContext): ReadonlyArray<Finding> => {
  const out: Finding[] = [];
  for (const block of ctx.css) noBoldHeadingsBlock(ctx, block, out);
  return out;
};

const SPACING_RE =
  /\b(?:padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|gap)\s*:[^;}"']+/gi;
const PX_VALUE_RE = /\b(\d+(?:\.\d+)?)px\b/g;

const isOffRhythm = (px: number, allowed: ReadonlySet<number>): boolean =>
  px <= MAX_RHYTHM_PX && px % 4 !== 0 && !allowed.has(px);

const collectOffRhythmDecl = (ctx: LintContext, block: CssBlock, match: RegExpExecArray, out: Finding[]): void => {
  const decl = match[0];
  if (!decl.includes("px")) return;
  const prop = decl.slice(0, decl.indexOf(":")).trim();
  const allowed = ctx.compiled.allowedSpacing;
  let line = 0;
  PX_VALUE_RE.lastIndex = 0;
  let pm = PX_VALUE_RE.exec(decl);
  while (pm !== null) {
    const px = Number(pm[1]);
    if (isOffRhythm(px, allowed)) {
      if (line === 0) line = ctx.lineAt(block.offset + match.index);
      out.push({
        rule: "no-one-off-values",
        line,
        token: `${prop}: ${px}px`,
        message: `Arbitrary ${prop} ${px}px breaks the tri-site 4px rhythm. Snap to ${Math.round(px / 4) * 4}px.`,
      });
    }
    pm = PX_VALUE_RE.exec(decl);
  }
};

const noOneOffValues = (ctx: LintContext): ReadonlyArray<Finding> => {
  const out: Finding[] = [];
  for (const block of ctx.css) {
    SPACING_RE.lastIndex = 0;
    let m = SPACING_RE.exec(block.text);
    while (m !== null) {
      collectOffRhythmDecl(ctx, block, m, out);
      m = SPACING_RE.exec(block.text);
    }
  }
  return out;
};

const BORDER_RADIUS_RE = /border-radius\s*:\s*(\d+)px/gi;

const crispFrameRadiusBlock = (ctx: LintContext, block: CssBlock, out: Finding[]): void => {
  const max = ctx.compiled.maxFrameRadiusPx;
  BORDER_RADIUS_RE.lastIndex = 0;
  let m = BORDER_RADIUS_RE.exec(block.text);
  while (m !== null) {
    const px = Number(m[1]);
    if (px > max && px < PILL_RADIUS_PX) {
      out.push({
        rule: "crisp-frame-radius",
        line: ctx.lineAt(block.offset + m.index),
        token: m[0],
        message: `Bubbly ${m[0]} breaks tri-site architectural geometry (3px frames, ${max}px max).`,
      });
    }
    m = BORDER_RADIUS_RE.exec(block.text);
  }
};

const crispFrameRadius = (ctx: LintContext): ReadonlyArray<Finding> => {
  const out: Finding[] = [];
  for (const block of ctx.css) crispFrameRadiusBlock(ctx, block, out);
  return out;
};

const PRIMARY_ACTION_RE =
  /<(?:button|a)\b[^>]*(?:variant\s*=\s*["']primary["']|class\s*=\s*["'][^"']*\b(?:btn-primary|primary-cta)\b[^"']*["'])[^>]*>/gi;

const limitPerView = (ctx: LintContext): ReadonlyArray<Finding> => {
  if (ctx.isStylesheet) return [];
  const max = ctx.compiled.maxPrimaryActions;
  PRIMARY_ACTION_RE.lastIndex = 0;
  let count = 0;
  let extraToken = "";
  let extraIndex = -1;
  let m = PRIMARY_ACTION_RE.exec(ctx.markup);
  while (m !== null) {
    if (count === max) {
      extraToken = m[0].slice(0, 60);
      extraIndex = m.index;
    }
    count += 1;
    m = PRIMARY_ACTION_RE.exec(ctx.markup);
  }
  if (extraIndex === -1) return [];
  return [
    {
      rule: "limit-per-view",
      line: ctx.lineAt(extraIndex),
      token: extraToken,
      message: `Found ${count} primary actions in one view (max ${max}). Downgrade secondary actions to ghost or link.`,
    },
  ];
};

const STACKED_HEADER_RE =
  /<(?:header|div)\b[^>]*class\s*=\s*["'][^"']*\b(?:hud-top|top-chrome|topbar|widget-header|card-header-bar)\b[^"']*["'][^>]*>/gi;

const noStackedHeaders = (ctx: LintContext): ReadonlyArray<Finding> => {
  if (ctx.isStylesheet) return [];
  const out: Finding[] = [];
  STACKED_HEADER_RE.lastIndex = 0;
  let m = STACKED_HEADER_RE.exec(ctx.markup);
  while (m !== null) {
    const tag = m[0];
    out.push({
      rule: "no-stacked-headers",
      line: ctx.lineAt(m.index),
      token: tag.slice(0, 64),
      message: `Boxed top/card chrome "${tag.slice(0, 42)}..." violates tri-site zero-slop framing. Float a bare mono label above the frame instead.`,
    });
    m = STACKED_HEADER_RE.exec(ctx.markup);
  }
  return out;
};

const MOTION_RE = /@keyframes\b|transition\s*:/i;
const REDUCED_MOTION_RE = /prefers-reduced-motion\s*:\s*reduce/i;

const requireReducedMotion = (ctx: LintContext): ReadonlyArray<Finding> => {
  if (!MOTION_RE.test(ctx.source) || REDUCED_MOTION_RE.test(ctx.source)) return [];
  return [
    {
      rule: "require-reduced-motion",
      line: 1,
      token: "@media (prefers-reduced-motion: reduce)",
      message: "Animations or transitions without an @media (prefers-reduced-motion: reduce) guard.",
    },
  ];
};

const METRIC_CLASS_HINT_RE = /\.(?:big|kpi|metric)(?![\w-])/;
const METRIC_CLASS_RE = /\.(big|kpi|metric)(?![\w-])/g;
const TABULAR_NUMS_RE = /font-variant-numeric\s*:[^;}]*tabular-nums/i;

interface MetricRule {
  readonly className: string;
  readonly tabular: boolean;
  readonly line: number;
}

const collectSelectorMetrics = (
  ctx: LintContext,
  blockOffset: number,
  selector: string,
  selectorOffset: number,
  tabular: boolean,
  out: MetricRule[],
): void => {
  METRIC_CLASS_RE.lastIndex = 0;
  let cm = METRIC_CLASS_RE.exec(selector);
  while (cm !== null) {
    out.push({
      className: cm[1] ?? "",
      tabular,
      line: ctx.lineAt(blockOffset + selectorOffset + cm.index + 1),
    });
    cm = METRIC_CLASS_RE.exec(selector);
  }
};

const checkRuleMetrics = (
  ctx: LintContext,
  block: CssBlock,
  start: number,
  open: number,
  close: number,
  out: MetricRule[],
): void => {
  const selector = block.text.slice(start, open);
  if (!METRIC_CLASS_HINT_RE.test(selector)) return;
  const tabular = TABULAR_NUMS_RE.test(block.text.slice(open + 1, close));
  collectSelectorMetrics(ctx, block.offset, selector, start, tabular, out);
};

const findNextRule = (text: string, from: number): readonly [number, number, number] | null => {
  let pos = from;
  for (;;) {
    const open = text.indexOf("{", pos);
    if (open === -1) return null;
    const close = text.indexOf("}", open + 1);
    if (close === -1) return null;
    const nestedOpen = text.indexOf("{", open + 1);
    if (nestedOpen === -1 || nestedOpen > close) return [pos, open, close];
    pos = open + 1;
  }
};

/** O(N) brace scan for innermost CSS rule blocks, avoiding `[^{}]+\{[^{}]*\}` backtracking. */
const collectBlockMetrics = (ctx: LintContext, block: CssBlock, out: MetricRule[]): void => {
  if (block.isInline || !METRIC_CLASS_HINT_RE.test(block.text)) return;
  let pos = 0;
  for (;;) {
    const rule = findNextRule(block.text, pos);
    if (rule === null) break;
    checkRuleMetrics(ctx, block, rule[0], rule[1], rule[2], out);
    pos = rule[2] + 1;
  }
};

const collectMetricRules = (ctx: LintContext): ReadonlyArray<MetricRule> => {
  const out: MetricRule[] = [];
  for (const block of ctx.css) collectBlockMetrics(ctx, block, out);
  return out;
};

/** Warns once per metric class that no rule gives tabular figures. */
const requireTabularNums = (ctx: LintContext): ReadonlyArray<Finding> => {
  const metricRules = collectMetricRules(ctx);
  if (metricRules.length === 0) return [];
  const satisfied = new Set<string>();
  for (const r of metricRules) if (r.tabular) satisfied.add(r.className);
  const firstByClass = new Map<string, MetricRule>();
  for (const r of metricRules) {
    if (!satisfied.has(r.className) && !firstByClass.has(r.className)) firstByClass.set(r.className, r);
  }
  const findings: Finding[] = [];
  for (const r of firstByClass.values()) {
    findings.push({
      rule: "require-tabular-nums",
      line: r.line,
      token: `.${r.className}`,
      message: `.${r.className} shows metrics without font-variant-numeric: lining-nums tabular-nums.`,
    });
  }
  return findings;
};

interface RuleCheck {
  readonly severity: DesignLintIssue["severity"];
  readonly run: (ctx: LintContext) => ReadonlyArray<Finding>;
  readonly nextStep: string;
}

const RULE_CHECKS: ReadonlyArray<RuleCheck> = [
  {
    severity: "error",
    run: noRawColor,
    nextStep: "Replace raw hex colors with var(--token) from the active palette, or define them inside :root.",
  },
  {
    severity: "error",
    run: noBoldHeadings,
    nextStep: "Drop font-weight to 400 (serif) or 500 (sans/mono); use size, not weight, for hierarchy.",
  },
  {
    severity: "error",
    run: noOneOffValues,
    nextStep: "Snap padding, margin, and gap to the 4px spacing scale.",
  },
  {
    severity: "error",
    run: crispFrameRadius,
    nextStep: "Use 3px frame corners (14px max).",
  },
  {
    severity: "error",
    run: limitPerView,
    nextStep: "Keep one primary action per card; restyle the rest as ghost buttons or links.",
  },
  {
    severity: "error",
    run: noStackedHeaders,
    nextStep: "Remove boxed header bars; float a bare 11px mono label above the frame instead.",
  },
  {
    severity: "error",
    run: requireReducedMotion,
    nextStep: "Add @media (prefers-reduced-motion: reduce) that disables animations and transitions.",
  },
  {
    severity: "warn",
    run: requireTabularNums,
    nextStep: "Add font-variant-numeric: lining-nums tabular-nums to .big, .kpi, and .metric rules.",
  },
];

const buildContext = (rules: TriSiteRules, source: string, fileName: string): LintContext => {
  const compiled = compileRules(rules);
  const isStylesheet = fileName.toLowerCase().endsWith(".css");
  const markup = !isStylesheet && SCRIPT_HINT_RE.test(source) ? source.replace(SCRIPT_TAG_RE, blankOut) : source;
  const css = isStylesheet ? [{ text: source, offset: 0, isInline: false }] : extractCssBlocks(markup);
  return { compiled, source, markup, css, isStylesheet, lineAt: makeLineLookup(source) };
};

/** Runs every tri-site rule over one HTML or CSS source. */
export const validateDesign = (rules: TriSiteRules, source: string, fileName: string): LintReport => {
  const ctx = buildContext(rules, source, fileName);
  const issues: DesignLintIssue[] = [];
  const nextSteps: string[] = [];
  let errorCount = 0;
  let warnCount = 0;
  for (const check of RULE_CHECKS) {
    const findings = check.run(ctx);
    if (findings.length === 0) continue;
    nextSteps.push(check.nextStep);
    if (check.severity === "error") errorCount += findings.length;
    else warnCount += findings.length;
    for (const f of findings) issues.push({ ...f, severity: check.severity });
  }
  if (issues.length > 0) nextSteps.push("Call get_design_guide for the full token list, then retry write_card.");
  return {
    ruleset: ctx.compiled.ruleset,
    errorCount,
    warnCount,
    issues,
    nextSteps,
  };
};

export const makeDsValidateLinter = (rules: TriSiteRules): DesignLinterShape => ({
  lint: (source, fileName) => Effect.sync(() => validateDesign(rules, source, fileName)),
});
