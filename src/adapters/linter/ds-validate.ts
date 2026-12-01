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

interface CssBlock {
  readonly text: string;
  readonly offset: number;
}

interface LintContext {
  readonly rules: TriSiteRules;
  readonly source: string;
  readonly markup: string;
  readonly css: ReadonlyArray<CssBlock>;
  readonly isStylesheet: boolean;
}

type Finding = Omit<DesignLintIssue, "severity">;

const blankOut = (text: string): string => text.replace(/[^\n]/g, " ");

const lineNumberAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

const lineAround = (text: string, index: number): string => {
  const start = text.lastIndexOf("\n", index) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? text.length : end);
};

/** `<style>` bodies and `style="..."` / `style='...'` values; each match is exactly the CSS text. */
const CSS_SOURCE_RE =
  /(?<=<style\b[^>]*>)[\s\S]*?(?=<\/style>)|(?<=\bstyle\s*=\s*")[^"]*(?=")|(?<=\bstyle\s*=\s*')[^']*(?=')/gi;

const extractCssBlocks = (markup: string): ReadonlyArray<CssBlock> =>
  [...markup.matchAll(CSS_SOURCE_RE)].map((m) => ({ text: m[0], offset: m.index }));

/** Token definitions (`:root`, `[data-theme]`, `.dark`) may hold raw hex; blank them, keeping offsets. */
const stripTokenBlocks = (css: string): string =>
  css.replace(/(?::root|\[data-theme[^\]]*\]|\.dark)\s*\{[^}]*\}/g, blankOut);

const scanCss = (
  ctx: LintContext,
  pattern: RegExp,
  check: (match: RegExpExecArray, block: CssBlock) => ReadonlyArray<Omit<Finding, "line">>,
): ReadonlyArray<Finding> =>
  ctx.css.flatMap((block) =>
    [...block.text.matchAll(pattern)].flatMap((m) =>
      check(m, block).map((f) => ({ ...f, line: lineNumberAt(ctx.source, block.offset + m.index) })),
    ),
  );

const noRawColor = (ctx: LintContext): ReadonlyArray<Finding> => {
  const tokenByHex = new Map(Object.entries(ctx.rules.tokens.colors).map(([tok, hex]) => [hex.toLowerCase(), tok]));
  const stripped = ctx.css.map((block) => ({ text: stripTokenBlocks(block.text), offset: block.offset }));
  return scanCss({ ...ctx, css: stripped }, /#[0-9a-f]{3,8}\b/gi, (m, block) => {
    if (/mask-image|data:image/i.test(lineAround(block.text, m.index))) return [];
    const token = tokenByHex.get(m[0].toLowerCase());
    const suggestion = token === undefined ? "var(--night | --ink | --soft | --rule | --blue)" : `var(${token})`;
    return [
      {
        rule: "no-raw-color",
        token: m[0],
        message: `Raw hex ${m[0]} bypasses the tri-site token palette. Replace with ${suggestion}.`,
      },
    ];
  });
};

const MONO_FAMILY_RE = /--mono|IBM Plex Mono|Geist Mono/i;

const noBoldHeadings = (ctx: LintContext): ReadonlyArray<Finding> =>
  scanCss(ctx, /(?<=font-weight\s*:\s*)(?:600|700|800|900|bold)\b/gi, (m, block) => {
    const weight = m[0];
    if (weight === "600" && MONO_FAMILY_RE.test(lineAround(block.text, m.index))) return [];
    return [
      {
        rule: "no-bold-headings",
        token: `font-weight: ${weight}`,
        message: `Weight "${weight}" violates tri-site typography (serif 400, sans 400-500). Use scale or 500 instead.`,
      },
    ];
  });

const SPACING_RE =
  /\b(?:padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|gap)\s*:[^;}"']+/gi;

const isOffRhythm = (px: number, allowed: ReadonlySet<number>): boolean =>
  px <= MAX_RHYTHM_PX && px % 4 !== 0 && !allowed.has(px);

const noOneOffValues = (ctx: LintContext): ReadonlyArray<Finding> => {
  const allowed = new Set(ctx.rules.tokens.spacing.allowedPx);
  return scanCss(ctx, SPACING_RE, (m) => {
    const prop = m[0].slice(0, m[0].indexOf(":")).trim();
    return [...m[0].matchAll(/\b\d+(?:\.\d+)?(?=px\b)/g)]
      .map((pm) => Number(pm[0]))
      .filter((px) => isOffRhythm(px, allowed))
      .map((px) => ({
        rule: "no-one-off-values",
        token: `${prop}: ${px}px`,
        message: `Arbitrary ${prop} ${px}px breaks the tri-site 4px rhythm. Snap to ${Math.round(px / 4) * 4}px.`,
      }));
  });
};

const crispFrameRadius = (ctx: LintContext): ReadonlyArray<Finding> => {
  const max = ctx.rules.rules["crisp-frame-radius"].maxFrameRadiusPx;
  return scanCss(ctx, /border-radius\s*:\s*(\d+)px/gi, (m) => {
    const px = Number(m[1]);
    if (px <= max || px >= PILL_RADIUS_PX) return [];
    return [
      {
        rule: "crisp-frame-radius",
        token: m[0],
        message: `Bubbly ${m[0]} breaks tri-site architectural geometry (3px frames, ${max}px max).`,
      },
    ];
  });
};

const PRIMARY_ACTION_RE =
  /<(?:button|a)\b[^>]*(?:variant\s*=\s*["']primary["']|class\s*=\s*["'][^"']*\b(?:btn-primary|primary-cta)\b[^"']*["'])[^>]*>/gi;

const limitPerView = (ctx: LintContext): ReadonlyArray<Finding> => {
  const max = ctx.rules.rules["limit-per-view"].maxPrimaryActions;
  const matches = [...ctx.markup.matchAll(PRIMARY_ACTION_RE)];
  const extra = matches[max];
  if (ctx.isStylesheet || extra === undefined) return [];
  return [
    {
      rule: "limit-per-view",
      line: lineNumberAt(ctx.source, extra.index),
      token: extra[0].slice(0, 60),
      message: `Found ${matches.length} primary actions in one view (max ${max}). Downgrade secondary actions to ghost or link.`,
    },
  ];
};

const STACKED_HEADER_RE =
  /<(?:header|div)\b[^>]*class\s*=\s*["'][^"']*\b(?:hud-top|top-chrome|topbar|widget-header|card-header-bar)\b[^"']*["'][^>]*>/gi;

const noStackedHeaders = (ctx: LintContext): ReadonlyArray<Finding> =>
  ctx.isStylesheet
    ? []
    : [...ctx.markup.matchAll(STACKED_HEADER_RE)].map((m) => ({
        rule: "no-stacked-headers",
        line: lineNumberAt(ctx.source, m.index),
        token: m[0].slice(0, 64),
        message: `Boxed top/card chrome "${m[0].slice(0, 42)}..." violates tri-site zero-slop framing. Float a bare mono label above the frame instead.`,
      }));

const requireReducedMotion = (ctx: LintContext): ReadonlyArray<Finding> => {
  const hasMotion = /@keyframes\b|transition\s*:/i.test(ctx.source);
  if (!hasMotion || /prefers-reduced-motion\s*:\s*reduce/i.test(ctx.source)) return [];
  return [
    {
      rule: "require-reduced-motion",
      line: 1,
      token: "@media (prefers-reduced-motion: reduce)",
      message: "Animations or transitions without an @media (prefers-reduced-motion: reduce) guard.",
    },
  ];
};

const CSS_RULE_RE = /[^{}]+\{[^{}]*\}/g;
const METRIC_CLASS_RE = /(?<=\.)(?:big|kpi|metric)(?![\w-])/g;
const TABULAR_NUMS_RE = /font-variant-numeric\s*:[^;}]*tabular-nums/i;

interface MetricRule {
  readonly className: string;
  readonly tabular: boolean;
  readonly line: number;
}

const collectMetricRules = (ctx: LintContext): ReadonlyArray<MetricRule> =>
  ctx.css.flatMap((block) =>
    [...block.text.matchAll(CSS_RULE_RE)].flatMap((m) => {
      const brace = m[0].indexOf("{");
      const tabular = TABULAR_NUMS_RE.test(m[0].slice(brace));
      return [...m[0].slice(0, brace).matchAll(METRIC_CLASS_RE)].map((cm) => ({
        className: cm[0],
        tabular,
        line: lineNumberAt(ctx.source, block.offset + m.index + cm.index),
      }));
    }),
  );

/** Warns once per metric class that no rule gives tabular figures. */
const requireTabularNums = (ctx: LintContext): ReadonlyArray<Finding> => {
  const metricRules = collectMetricRules(ctx);
  const satisfied = new Set(metricRules.filter((r) => r.tabular).map((r) => r.className));
  const firstByClass = new Map<string, MetricRule>();
  for (const r of metricRules)
    if (!satisfied.has(r.className) && !firstByClass.has(r.className)) firstByClass.set(r.className, r);
  return [...firstByClass.values()].map((r) => ({
    rule: "require-tabular-nums",
    line: r.line,
    token: `.${r.className}`,
    message: `.${r.className} shows metrics without font-variant-numeric: lining-nums tabular-nums.`,
  }));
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
  const isStylesheet = fileName.toLowerCase().endsWith(".css");
  const markup = source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blankOut);
  const css = isStylesheet ? [{ text: source, offset: 0 }] : extractCssBlocks(markup);
  return { rules, source, markup, css, isStylesheet };
};

/** Runs every tri-site rule over one HTML or CSS source. */
export const validateDesign = (rules: TriSiteRules, source: string, fileName: string): LintReport => {
  const ctx = buildContext(rules, source, fileName);
  const issues: DesignLintIssue[] = [];
  const nextSteps: string[] = [];
  for (const check of RULE_CHECKS) {
    const findings = check.run(ctx);
    issues.push(...findings.map((f) => ({ ...f, severity: check.severity })));
    if (findings.length !== 0) nextSteps.push(check.nextStep);
  }
  if (issues.length > 0) nextSteps.push("Call get_design_guide for the full token list, then retry write_card.");
  return {
    ruleset: `${rules.name} (${rules.source})`,
    errorCount: issues.filter((i) => i.severity === "error").length,
    warnCount: issues.filter((i) => i.severity === "warn").length,
    issues,
    nextSteps,
  };
};

export const makeDsValidateLinter = (rules: TriSiteRules): DesignLinterShape => ({
  lint: (source, fileName) => Effect.sync(() => validateDesign(rules, source, fileName)),
});
