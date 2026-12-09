import type { HtmlKit, Palette } from "../../domain/board.ts";

/** Raw Draugh palette tokens exposed inside `/s/:id` and Chromium captures. */
export const PALETTE_TOKENS = {
  "--void": "#09090b",
  "--void-surface": "#111114",
  "--void-rule": "#232329",
  "--night": "#101028",
  "--screen": "#0a0a1e",
  "--ink": "#f2f2f2",
  "--soft": "#adb0d0",
  "--faint": "#7275a0",
  "--rule": "#2a2c57",
  "--blue": "#2f3cff",
  "--blue-soft": "#98a0ff",
  "--mark-human": "#f43f5e",
  "--mark-human-light": "#d62839",
  "--ground-light": "#ffffff",
  "--surface-light": "#f6f6f7",
  "--ink-light": "#111113",
  "--rule-light": "#e5e5ea",
  "--ground-peach": "#faf2e9",
  "--surface-peach": "#fff9f2",
  "--ink-peach": "#1f1915",
  "--soft-peach": "#64574d",
  "--faint-peach": "#9b8c80",
  "--rule-peach": "#e8dacb",
  "--blue-soft-peach": "#4f5bff",
} as const;

interface Accent {
  readonly bg: string;
  readonly text: string;
  readonly border: string;
}

interface PaletteRoles {
  readonly scheme: "light" | "dark";
  readonly ground: string;
  readonly surface: string;
  readonly ink: string;
  readonly soft: string;
  readonly rule: string;
  readonly accent: string;
  readonly mark: string;
  readonly bgTertiary: string;
  readonly textSecondary: string;
  readonly textTertiary: string;
  readonly borderPrimary: string;
  readonly info: Accent;
  readonly success: Accent;
  readonly warning: Accent;
  readonly danger: Accent;
}

const PALETTE_ROLES = {
  light: {
    scheme: "light",
    ground: "--ground-light",
    surface: "--surface-light",
    ink: "--ink-light",
    soft: "--faint",
    rule: "--rule-light",
    accent: "--blue",
    mark: "--mark-human-light",
    bgTertiary: "#ececef",
    textSecondary: "#59636e",
    textTertiary: "var(--faint)",
    borderPrimary: "#c7c7d1",
    info: { bg: "#e6ebff", text: "var(--blue)", border: "#6b76ff" },
    success: { bg: "#dafbe1", text: "#1a7f37", border: "#4ac26b" },
    warning: { bg: "#fff8c5", text: "#9a6700", border: "#d4a72c" },
    danger: { bg: "#ffebe9", text: "var(--mark-human-light)", border: "#ff8182" },
  },
  peach: {
    scheme: "light",
    ground: "--ground-peach",
    surface: "--surface-peach",
    ink: "--ink-peach",
    soft: "--soft-peach",
    rule: "--rule-peach",
    accent: "--blue",
    mark: "--mark-human-light",
    bgTertiary: "#f2e6d8",
    textSecondary: "var(--soft-peach)",
    textTertiary: "var(--faint-peach)",
    borderPrimary: "#d6c4b2",
    info: { bg: "#e6e9ff", text: "var(--blue)", border: "#6b76ff" },
    success: { bg: "#e3f1df", text: "#1f6f37", border: "#4fa866" },
    warning: { bg: "#faeacc", text: "#945f00", border: "#d19a2e" },
    danger: { bg: "#fce2df", text: "var(--mark-human-light)", border: "#e87a82" },
  },
  black: {
    scheme: "dark",
    ground: "--void",
    surface: "--void-surface",
    ink: "--ink",
    soft: "--soft",
    rule: "--void-rule",
    accent: "--blue-soft",
    mark: "--mark-human",
    bgTertiary: "#18181d",
    textSecondary: "var(--soft)",
    textTertiary: "var(--faint)",
    borderPrimary: "#363640",
    info: { bg: "rgba(47, 60, 255, 0.18)", text: "var(--blue-soft)", border: "#6b76ff" },
    success: { bg: "rgba(63, 185, 80, 0.15)", text: "#5fc48d", border: "#4ac26b" },
    warning: { bg: "rgba(210, 153, 34, 0.15)", text: "#e3b341", border: "#d4a72c" },
    danger: { bg: "rgba(244, 63, 94, 0.16)", text: "var(--mark-human)", border: "var(--mark-human)" },
  },
  night: {
    scheme: "dark",
    ground: "--night",
    surface: "--screen",
    ink: "--ink",
    soft: "--soft",
    rule: "--rule",
    accent: "--blue-soft",
    mark: "--mark-human",
    bgTertiary: "#171838",
    textSecondary: "var(--soft)",
    textTertiary: "var(--faint)",
    borderPrimary: "#3b3e73",
    info: { bg: "rgba(152, 160, 255, 0.16)", text: "var(--blue-soft)", border: "var(--blue-soft)" },
    success: { bg: "rgba(63, 185, 80, 0.15)", text: "#5fc48d", border: "#4ac26b" },
    warning: { bg: "rgba(210, 153, 34, 0.15)", text: "#e3b341", border: "#d4a72c" },
    danger: { bg: "rgba(244, 63, 94, 0.16)", text: "var(--mark-human)", border: "var(--mark-human)" },
  },
} satisfies Record<Palette, PaletteRoles>;

const KIT_ACCENTS = {
  light: {
    "--c-teal-bg": "#e1f4f1",
    "--c-teal-line": "#1fa996",
    "--c-teal-text": "#0c6e62",
    "--c-coral-bg": "#fdece5",
    "--c-coral-line": "#e8835e",
    "--c-coral-text": "#a44f28",
  },
  dark: {
    "--c-teal-bg": "rgba(31, 169, 150, 0.18)",
    "--c-teal-line": "#1fa996",
    "--c-teal-text": "#6fd0c2",
    "--c-coral-bg": "rgba(232, 131, 94, 0.18)",
    "--c-coral-line": "#e8835e",
    "--c-coral-text": "#f0a987",
  },
} as const;

/** Static typography and radius tokens shared by Sideshow HTML cards and T3 Code snippets. */
const STATIC_TOKENS = {
  "--background": "var(--desk-ground)",
  "--foreground": "var(--desk-ink)",
  "--card": "var(--desk-surface)",
  "--card-foreground": "var(--desk-ink)",
  "--popover": "var(--desk-surface)",
  "--popover-foreground": "var(--desk-ink)",
  "--secondary": "var(--desk-surface)",
  "--secondary-foreground": "var(--desk-soft)",
  "--border": "var(--desk-rule)",
  "--input": "var(--desk-rule)",
  "--ring": "var(--desk-accent)",
  "--muted": "var(--desk-surface)",
  "--muted-foreground": "var(--desk-soft)",
  "--accent": "var(--desk-surface)",
  "--accent-foreground": "var(--desk-ink)",
  "--primary": "var(--desk-accent)",
  "--primary-foreground": "var(--desk-ground)",
  "--destructive": "var(--desk-mark)",
  "--destructive-foreground": "var(--desk-ground)",
  "--radius": "3px",
  "--font-sans": '"Instrument Sans", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  "--font-serif": '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
  "--font-mono": '"IBM Plex Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  "--border-radius-md": "8px",
  "--border-radius-lg": "12px",
  "--border-radius-xl": "16px",
} as const;

const cssDecls = (entries: Readonly<Record<string, string>>): ReadonlyArray<string> =>
  Object.entries(entries).map(([name, value]) => `${name}:${value}`);

const sideshowColorDecls = (role: PaletteRoles): ReadonlyArray<string> =>
  cssDecls({
    "--color-background-primary": `var(${role.ground})`,
    "--color-background-secondary": `var(${role.surface})`,
    "--color-background-tertiary": role.bgTertiary,
    "--color-background-info": role.info.bg,
    "--color-background-success": role.success.bg,
    "--color-background-warning": role.warning.bg,
    "--color-background-danger": role.danger.bg,
    "--color-text-primary": `var(${role.ink})`,
    "--color-text-secondary": role.textSecondary,
    "--color-text-tertiary": role.textTertiary,
    "--color-text-info": role.info.text,
    "--color-text-success": role.success.text,
    "--color-text-warning": role.warning.text,
    "--color-text-danger": role.danger.text,
    "--color-border-primary": role.borderPrimary,
    "--color-border-secondary": `var(${role.rule})`,
    "--color-border-tertiary": `var(${role.rule})`,
    "--color-border-info": role.info.border,
    "--color-border-success": role.success.border,
    "--color-border-warning": role.warning.border,
    "--color-border-danger": role.danger.border,
  });

const deskRoleDecls = (role: PaletteRoles): ReadonlyArray<string> =>
  cssDecls({
    "--desk-ground": `var(${role.ground})`,
    "--desk-surface": `var(${role.surface})`,
    "--desk-ink": `var(${role.ink})`,
    "--desk-soft": `var(${role.soft})`,
    "--desk-rule": `var(${role.rule})`,
    "--desk-accent": `var(${role.accent})`,
    "--desk-mark": `var(${role.mark})`,
  });

/**
 * Full `:root` token sheet for one Draugh palette: raw palette tokens, `--desk-*` roles, Sideshow
 * `--color-*` + `--c-teal-*`/`--c-coral-*` + `--font-*`/`--border-radius-*` tokens, and T3 Code aliases.
 */
export const paletteCss = (palette: Palette): string => {
  const role = PALETTE_ROLES[palette];
  const vars = [
    ...cssDecls(PALETTE_TOKENS),
    ...deskRoleDecls(role),
    ...sideshowColorDecls(role),
    ...cssDecls(KIT_ACCENTS[role.scheme]),
    ...cssDecls(STATIC_TOKENS),
    `color-scheme:${role.scheme}`,
  ].join(";");
  return [
    `:root{${vars}}`,
    // `height:auto` + `flow-root` lets the body report its true content height, so auto cards shrink as well as grow.
    "html,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
  ].join("\n");
};

/** Built-in Sideshow HTML kit: box-sizing, body rhythm, pre-styled form controls, and SVG utility classes. */
export const HTML_KIT_CSS = `
html{box-sizing:border-box;scrollbar-width:none}
html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}
*,*::before,*::after{box-sizing:inherit}
body{padding:16px;font:16px/1.6 var(--font-sans)}
button{font:500 14px/1.4 var(--font-sans);color:var(--color-text-primary);background:none;border:0.5px solid var(--color-border-secondary);border-radius:var(--border-radius-md);padding:6px 14px;cursor:pointer}
button:hover{background:var(--color-background-secondary)}
input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea{font:14px/1.4 var(--font-sans);color:var(--color-text-primary);background:var(--color-background-primary);border:0.5px solid var(--color-border-secondary);border-radius:var(--border-radius-md);padding:6px 10px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--color-border-info)}
input::placeholder,textarea::placeholder{color:var(--color-text-tertiary)}
textarea{resize:vertical}
input[type=checkbox],input[type=radio],input[type=range],progress{accent-color:var(--color-border-info)}
svg{font-family:var(--font-sans);fill:var(--color-text-primary)}
.t{font-size:14px}
.ts{font-size:12px;fill:var(--color-text-secondary)}
.th{font-size:14px;font-weight:500}
.box{fill:var(--color-background-secondary);stroke:var(--color-border-tertiary);rx:8px}
.arr{stroke:var(--color-text-secondary);stroke-width:1.2;fill:none}
.leader{stroke:var(--color-border-secondary);stroke-width:1;stroke-dasharray:3 4;fill:none}
.node{cursor:pointer}
.node:hover{opacity:0.75}
.c-blue,.c-blue .box{fill:var(--color-background-info);stroke:var(--color-border-info)}
.c-blue text,text.c-blue{fill:var(--color-text-info);stroke:none}
.c-teal,.c-teal .box{fill:var(--c-teal-bg);stroke:var(--c-teal-line)}
.c-teal text,text.c-teal{fill:var(--c-teal-text);stroke:none}
.c-amber,.c-amber .box{fill:var(--color-background-warning);stroke:var(--color-border-warning)}
.c-amber text,text.c-amber{fill:var(--color-text-warning);stroke:none}
.c-coral,.c-coral .box{fill:var(--c-coral-bg);stroke:var(--c-coral-line)}
.c-coral text,text.c-coral{fill:var(--c-coral-text);stroke:none}
.c-green,.c-green .box{fill:var(--color-background-success);stroke:var(--color-border-success)}
.c-green text,text.c-green{fill:var(--color-text-success);stroke:none}
.c-red,.c-red .box{fill:var(--color-background-danger);stroke:var(--color-border-danger)}
.c-red text,text.c-red{fill:var(--color-text-danger);stroke:none}
.c-gray,.c-gray .box{fill:var(--color-background-secondary);stroke:var(--color-border-secondary)}
.c-gray text,text.c-gray{fill:var(--color-text-secondary);stroke:none}
`;

/** Shared `<defs>` so card SVGs can use `marker-end="url(#arrow)"`. */
export const ARROW_DEFS =
  '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
  '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">' +
  '<path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs></svg>';

const KIT_CORE_CSS = `
.stack{display:flex;flex-direction:column;gap:8px}.stack.sm{gap:4px}.stack.lg{gap:16px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.row.sm{gap:4px}
.between{display:flex;align-items:center;justify-content:space-between;gap:12px}
.grow{flex:1;min-width:0}
.title{font:500 15px/1.35 var(--font-sans);color:var(--color-text-primary)}
.dim{color:var(--color-text-secondary)}.faint{color:var(--color-text-tertiary)}
.mono{font-family:var(--font-mono)}.num{font-variant-numeric:tabular-nums}
.hr{height:1px;border:0;margin:2px 0;background:var(--color-border-secondary)}
.kbd{font:400 12px/1 var(--font-mono);padding:2px 6px;border:1px solid var(--color-border-secondary);border-bottom-width:2px;border-radius:6px;background:var(--color-background-secondary);color:var(--color-text-secondary)}
`;

const ISSUES_KIT_CSS = `
.card{background:var(--color-background-primary);border:1px solid var(--color-border-secondary);border-radius:var(--border-radius-lg);padding:14px 16px}
.card.soft{background:var(--color-background-secondary)}
.badge{display:inline-flex;align-items:center;gap:5px;font:500 12px/1.4 var(--font-sans);padding:2px 9px;border-radius:999px;background:var(--color-background-secondary);color:var(--color-text-secondary)}
.badge.ok{background:var(--color-background-success);color:var(--color-text-success)}
.badge.info{background:var(--color-background-info);color:var(--color-text-info)}
.badge.warn{background:var(--color-background-warning);color:var(--color-text-warning)}
.badge.danger{background:var(--color-background-danger);color:var(--color-text-danger)}
.chip{display:inline-flex;align-items:center;gap:4px;font:400 12px/1.4 var(--font-mono);padding:1px 7px;border-radius:var(--border-radius-md);border:1px solid var(--color-border-secondary);color:var(--color-text-secondary)}
.dot{width:8px;height:8px;border-radius:999px;background:var(--color-text-tertiary);flex:none}
.dot.ok{background:var(--color-text-success)}.dot.info{background:var(--color-text-info)}.dot.warn{background:var(--color-text-warning)}.dot.danger{background:var(--color-text-danger)}
.bar{height:6px;border-radius:999px;background:var(--color-background-secondary);overflow:hidden}
.bar>i{display:block;height:100%;border-radius:inherit;background:var(--color-text-success)}
.tree{display:flex;flex-direction:column;gap:7px;margin:0;padding:0;list-style:none}
.tree .tree{margin-top:7px;margin-left:9px;padding-left:14px;border-left:1px solid var(--color-border-secondary)}
`;

const SLIDES_KIT_CSS = `
.deck{display:grid;min-height:140px}
.deck>.slide{grid-area:1/1;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .3s ease,visibility 0s linear .3s}
.deck>.slide.on{opacity:1;visibility:visible;pointer-events:auto;transition:opacity .3s ease}
@media (prefers-reduced-motion:reduce){.deck>.slide{transition:none}}
.deck>.slide h2{font:500 22px/1.3 var(--font-sans);margin:0 0 14px}
.deck-ctl{display:flex;align-items:center;justify-content:center;gap:14px;margin-top:18px;padding-top:14px;border-top:1px solid var(--color-border-secondary)}
.deck-dots{display:inline-flex;gap:7px}
.deck-dots i{width:7px;height:7px;border-radius:999px;background:var(--color-border-primary);cursor:pointer}
.deck-dots i.on{background:var(--color-text-info)}
.deck-num{font:400 13px/1 var(--font-mono);color:var(--color-text-tertiary);min-width:46px;text-align:center}
`;

const SLIDES_KIT_JS = `(() => {
  const init = () => {
    const deck = document.querySelector(".deck");
    if (!deck) return;
    const slides = [...deck.querySelectorAll(":scope > .slide")];
    if (slides.length === 0) return;
    let i = 0;
    const ctl = document.createElement("div");
    ctl.className = "deck-ctl";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.setAttribute("aria-label", "Previous slide");
    prev.textContent = "\\u2039";
    const next = document.createElement("button");
    next.type = "button";
    next.setAttribute("aria-label", "Next slide");
    next.textContent = "\\u203a";
    const dots = document.createElement("span");
    dots.className = "deck-dots";
    const num = document.createElement("span");
    num.className = "deck-num";
    const go = (n) => {
      i = (n + slides.length) % slides.length;
      slides.forEach((s, k) => s.classList.toggle("on", k === i));
      [...dots.children].forEach((d, k) => d.classList.toggle("on", k === i));
      num.textContent = (i + 1) + " / " + slides.length;
    };
    slides.forEach((_, k) => {
      const d = document.createElement("i");
      d.setAttribute("role", "button");
      d.addEventListener("click", () => go(k));
      dots.appendChild(d);
    });
    ctl.append(prev, dots, num, next);
    deck.appendChild(ctl);
    prev.addEventListener("click", () => go(i - 1));
    next.addEventListener("click", () => go(i + 1));
    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.altKey || e.ctrlKey) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); go(i + 1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(i - 1); }
    });
    go(0);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();`;

interface KitAssets {
  readonly css: string;
  readonly js: string;
}

const KIT_BUNDLES = {
  issues: { css: ISSUES_KIT_CSS, js: "" },
  slides: { css: SLIDES_KIT_CSS, js: SLIDES_KIT_JS },
} satisfies Record<HtmlKit, KitAssets>;

const EMPTY_KIT_ASSETS: KitAssets = { css: "", js: "" };

/** Discovery descriptor for one HTML kit (no CSS or JS payload), the shape of Sideshow's `GET /api/kits`. */
export interface KitSummary {
  readonly id: "builtin" | HtmlKit;
  readonly label: string;
  readonly summary: string;
  readonly classes: string;
  /** `false` for the built-in kit every html card gets; `true` for kits a card lists in `kits`. */
  readonly optIn: boolean;
}

const KIT_SUMMARIES: ReadonlyArray<KitSummary> = [
  {
    id: "builtin",
    label: "Built-in",
    summary: "pre-styled form controls and SVG utility classes in every html card",
    classes: "t · ts · th · box · arr · leader · node · c-{blue,teal,amber,coral,green,red,gray} · #arrow marker",
    optIn: false,
  },
  {
    id: "issues",
    label: "Issues",
    summary: "issue / PR / CI status — trees, badges, chips, rollup bars",
    classes: "card · tree · badge · chip · dot · bar",
    optIn: true,
  },
  {
    id: "slides",
    label: "Slides",
    summary: "a stepped, cross-fading deck with prev/next controls and a counter",
    classes: "deck · slide (+ injected controls)",
    optIn: true,
  },
];

/** `GET /v1/kits`: the built-in kit plus each opt-in kit (`issues`, `slides`), without their CSS/JS payloads. */
export const kitSummaries = (): ReadonlyArray<KitSummary> => KIT_SUMMARIES;

/** Resolves opt-in Sideshow kits (`issues`, `slides`) into combined CSS and inline JS; empty when none requested. */
export const kitAssets = (kits: ReadonlyArray<HtmlKit> | undefined): KitAssets => {
  if (kits === undefined || kits.length === 0) return EMPTY_KIT_ASSETS;
  const unique = [...new Set(kits)];
  return {
    css: KIT_CORE_CSS + unique.map((id) => KIT_BUNDLES[id].css).join(""),
    js: unique.map((id) => KIT_BUNDLES[id].js).join(""),
  };
};
