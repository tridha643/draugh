import type { HtmlKit } from "../../domain/card-meta.ts";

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

interface KitSummary {
  readonly id: "builtin" | HtmlKit;
  readonly label: string;
  readonly summary: string;
  readonly classes: string;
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

export const kitSummaries = (): ReadonlyArray<KitSummary> => KIT_SUMMARIES;

export const kitAssets = (kits: ReadonlyArray<HtmlKit> | undefined): KitAssets => {
  if (kits === undefined || kits.length === 0) return EMPTY_KIT_ASSETS;
  const unique = [...new Set(kits)];
  return {
    css: KIT_CORE_CSS + unique.map((id) => KIT_BUNDLES[id].css).join(""),
    js: unique.map((id) => KIT_BUNDLES[id].js).join(""),
  };
};
