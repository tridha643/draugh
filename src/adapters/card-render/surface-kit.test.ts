import { describe, expect, it } from "vitest";
import { PALETTES } from "../../domain/board-values.ts";
import { ARROW_DEFS, HTML_KIT_CSS } from "./surface-kit.ts";
import { PALETTE_TOKENS, paletteCss } from "./palette-tokens.ts";
import { kitAssets, kitSummaries } from "./kit-assets.ts";

describe("adapters/card-render/surface-kit", () => {
  it("summarizes the built-in kit and each opt-in kit for discovery, without payloads", () => {
    expect(kitSummaries()).toEqual([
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
    ]);
  });

  it("locks every raw token and generated CSS custom property across all five palettes", () => {
    expect(PALETTE_TOKENS).toEqual({
      "--void": "#08090a",
      "--void-surface": "#0f1011",
      "--void-rule": "#23252a",
      "--night": "#1b1c1d",
      "--screen": "#141516",
      "--ink": "#f7f8f8",
      "--soft": "#b3b5ba",
      "--faint": "#76787e",
      "--rule": "#2c2d30",
      "--blue": "#5e6ad2",
      "--blue-soft": "#949df5",
      "--mark-human": "#f43f5e",
      "--mark-human-light": "#d62839",
      "--ground-light": "#ffffff",
      "--surface-light": "#f9f9f9",
      "--ink-light": "#1b1c1f",
      "--rule-light": "#e6e6e8",
      "--ground-peach": "#faf2e9",
      "--surface-peach": "#fff9f2",
      "--ink-peach": "#1f1915",
      "--soft-peach": "#64574d",
      "--faint-peach": "#9b8c80",
      "--rule-peach": "#e8dacb",
      "--blue-soft-peach": "#5e6ad2",
      "--ground-claude": "#20201f",
      "--surface-claude": "#1a1a19",
      "--ink-claude": "#f0efec",
      "--soft-claude": "#c3c2b7",
      "--faint-claude": "#92908a",
      "--rule-claude": "#323230",
      "--accent-claude": "#a8a698",
      "--blue-claude": "#79a9eb",
    });

    const parseVars = (css: string): Readonly<Record<string, string>> => {
      const match = /^:root\{([^}]*)\}\n/.exec(css);
      if (match?.[1] === undefined) throw new Error("missing :root block");
      return Object.fromEntries(
        match[1].split(";").map((decl) => {
          const colon = decl.indexOf(":");
          return [decl.slice(0, colon), decl.slice(colon + 1)] as const;
        }),
      );
    };

    const shared = {
      ...PALETTE_TOKENS,
      "--font-sans": '"Instrument Sans", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      "--font-serif": '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
      "--font-mono": '"IBM Plex Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      "--border-radius-md": "8px",
      "--border-radius-lg": "12px",
      "--border-radius-xl": "16px",
    };

    const lightAccents = {
      "--c-teal-bg": "#e1f4f1",
      "--c-teal-line": "#1fa996",
      "--c-teal-text": "#0c6e62",
      "--c-coral-bg": "#fdece5",
      "--c-coral-line": "#e8835e",
      "--c-coral-text": "#a44f28",
    };

    const darkAccents = {
      "--c-teal-bg": "rgba(31, 169, 150, 0.18)",
      "--c-teal-line": "#1fa996",
      "--c-teal-text": "#6fd0c2",
      "--c-coral-bg": "rgba(232, 131, 94, 0.18)",
      "--c-coral-line": "#e8835e",
      "--c-coral-text": "#f0a987",
    };

    const expected = {
      light: {
        ...shared,
        ...lightAccents,
        "color-scheme": "light",
        "--desk-ground": "var(--ground-light)",
        "--desk-surface": "var(--surface-light)",
        "--desk-ink": "var(--ink-light)",
        "--desk-soft": "var(--faint)",
        "--desk-rule": "var(--rule-light)",
        "--desk-accent": "var(--blue)",
        "--desk-mark": "var(--mark-human-light)",
        "--color-background-primary": "var(--ground-light)",
        "--color-background-secondary": "var(--surface-light)",
        "--color-background-tertiary": "#ececef",
        "--color-background-info": "#e6ebff",
        "--color-background-success": "#dafbe1",
        "--color-background-warning": "#fff8c5",
        "--color-background-danger": "#ffebe9",
        "--color-text-primary": "var(--ink-light)",
        "--color-text-secondary": "#59636e",
        "--color-text-tertiary": "var(--faint)",
        "--color-text-info": "var(--blue)",
        "--color-text-success": "#1a7f37",
        "--color-text-warning": "#9a6700",
        "--color-text-danger": "var(--mark-human-light)",
        "--color-border-primary": "#c7c7d1",
        "--color-border-secondary": "var(--rule-light)",
        "--color-border-tertiary": "var(--rule-light)",
        "--color-border-info": "#6b76ff",
        "--color-border-success": "#4ac26b",
        "--color-border-warning": "#d4a72c",
        "--color-border-danger": "#ff8182",
      },
      peach: {
        ...shared,
        ...lightAccents,
        "color-scheme": "light",
        "--desk-ground": "var(--ground-peach)",
        "--desk-surface": "var(--surface-peach)",
        "--desk-ink": "var(--ink-peach)",
        "--desk-soft": "var(--soft-peach)",
        "--desk-rule": "var(--rule-peach)",
        "--desk-accent": "var(--blue)",
        "--desk-mark": "var(--mark-human-light)",
        "--color-background-primary": "var(--ground-peach)",
        "--color-background-secondary": "var(--surface-peach)",
        "--color-background-tertiary": "#f2e6d8",
        "--color-background-info": "#e6e9ff",
        "--color-background-success": "#e3f1df",
        "--color-background-warning": "#faeacc",
        "--color-background-danger": "#fce2df",
        "--color-text-primary": "var(--ink-peach)",
        "--color-text-secondary": "var(--soft-peach)",
        "--color-text-tertiary": "var(--faint-peach)",
        "--color-text-info": "var(--blue)",
        "--color-text-success": "#1f6f37",
        "--color-text-warning": "#945f00",
        "--color-text-danger": "var(--mark-human-light)",
        "--color-border-primary": "#d6c4b2",
        "--color-border-secondary": "var(--rule-peach)",
        "--color-border-tertiary": "var(--rule-peach)",
        "--color-border-info": "#6b76ff",
        "--color-border-success": "#4fa866",
        "--color-border-warning": "#d19a2e",
        "--color-border-danger": "#e87a82",
      },
      black: {
        ...shared,
        ...darkAccents,
        "color-scheme": "dark",
        "--desk-ground": "var(--void)",
        "--desk-surface": "var(--void-surface)",
        "--desk-ink": "var(--ink)",
        "--desk-soft": "var(--soft)",
        "--desk-rule": "var(--void-rule)",
        "--desk-accent": "var(--blue-soft)",
        "--desk-mark": "var(--mark-human)",
        "--color-background-primary": "var(--void)",
        "--color-background-secondary": "var(--void-surface)",
        "--color-background-tertiary": "#191a1c",
        "--color-background-info": "rgba(94, 106, 210, 0.2)",
        "--color-background-success": "rgba(63, 185, 80, 0.15)",
        "--color-background-warning": "rgba(210, 153, 34, 0.15)",
        "--color-background-danger": "rgba(244, 63, 94, 0.16)",
        "--color-text-primary": "var(--ink)",
        "--color-text-secondary": "var(--soft)",
        "--color-text-tertiary": "var(--faint)",
        "--color-text-info": "var(--blue-soft)",
        "--color-text-success": "#5fc48d",
        "--color-text-warning": "#e3b341",
        "--color-text-danger": "var(--mark-human)",
        "--color-border-primary": "#383b42",
        "--color-border-secondary": "var(--void-rule)",
        "--color-border-tertiary": "var(--void-rule)",
        "--color-border-info": "#6b76ff",
        "--color-border-success": "#4ac26b",
        "--color-border-warning": "#d4a72c",
        "--color-border-danger": "var(--mark-human)",
      },
      night: {
        ...shared,
        ...darkAccents,
        "color-scheme": "dark",
        "--desk-ground": "var(--night)",
        "--desk-surface": "var(--screen)",
        "--desk-ink": "var(--ink)",
        "--desk-soft": "var(--soft)",
        "--desk-rule": "var(--rule)",
        "--desk-accent": "var(--blue-soft)",
        "--desk-mark": "var(--mark-human)",
        "--color-background-primary": "var(--night)",
        "--color-background-secondary": "var(--screen)",
        "--color-background-tertiary": "#242526",
        "--color-background-info": "rgba(148, 157, 245, 0.16)",
        "--color-background-success": "rgba(63, 185, 80, 0.15)",
        "--color-background-warning": "rgba(210, 153, 34, 0.15)",
        "--color-background-danger": "rgba(244, 63, 94, 0.16)",
        "--color-text-primary": "var(--ink)",
        "--color-text-secondary": "var(--soft)",
        "--color-text-tertiary": "var(--faint)",
        "--color-text-info": "var(--blue-soft)",
        "--color-text-success": "#5fc48d",
        "--color-text-warning": "#e3b341",
        "--color-text-danger": "var(--mark-human)",
        "--color-border-primary": "#3f4043",
        "--color-border-secondary": "var(--rule)",
        "--color-border-tertiary": "var(--rule)",
        "--color-border-info": "var(--blue-soft)",
        "--color-border-success": "#4ac26b",
        "--color-border-warning": "#d4a72c",
        "--color-border-danger": "var(--mark-human)",
      },
      claude: {
        ...shared,
        ...darkAccents,
        "color-scheme": "dark",
        "--desk-ground": "var(--ground-claude)",
        "--desk-surface": "var(--surface-claude)",
        "--desk-ink": "var(--ink-claude)",
        "--desk-soft": "var(--soft-claude)",
        "--desk-rule": "var(--rule-claude)",
        "--desk-accent": "var(--accent-claude)",
        "--desk-mark": "var(--mark-human)",
        "--desk-link": "var(--blue-claude)",
        "--desk-quote": "rgba(240, 239, 236, 0.35)",
        "--desk-code-ink": "#ec7e7e",
        "--desk-code-chip": "rgba(240, 239, 236, 0.07)",
        "--desk-code-bg": "var(--surface-claude)",
        "--desk-code-font": "var(--font-mono)",
        "--desk-term-canvas": "#151515",
        "--desk-term-head": "var(--ground-claude)",
        "--desk-term-ink": "#e5e4df",
        "--diffs-addition-color-override": "#69ce60",
        "--diffs-deletion-color-override": "#f47e78",
        "--diffs-bg-addition-override": "#314d2d",
        "--diffs-bg-deletion-override": "#4b2c2b",
        "--diffs-bg-context-override": "#1f1f1e",
        "--diffs-fg-number-override": "#b1b1b1",
        "--color-background-primary": "var(--ground-claude)",
        "--color-background-secondary": "var(--surface-claude)",
        "--color-background-tertiary": "#292928",
        "--color-background-info": "rgba(121, 169, 235, 0.15)",
        "--color-background-success": "rgba(115, 195, 100, 0.15)",
        "--color-background-warning": "rgba(210, 153, 34, 0.15)",
        "--color-background-danger": "rgba(236, 126, 126, 0.15)",
        "--color-text-primary": "var(--ink-claude)",
        "--color-text-secondary": "var(--soft-claude)",
        "--color-text-tertiary": "var(--faint-claude)",
        "--color-text-info": "var(--blue-claude)",
        "--color-text-success": "#73c364",
        "--color-text-warning": "#e3b341",
        "--color-text-danger": "#ec7e7e",
        "--color-border-primary": "#444443",
        "--color-border-secondary": "var(--rule-claude)",
        "--color-border-tertiary": "var(--rule-claude)",
        "--color-border-info": "var(--blue-claude)",
        "--color-border-success": "#5da34f",
        "--color-border-warning": "#d4a72c",
        "--color-border-danger": "#d06a68",
      },
    };

    for (const palette of PALETTES) {
      const css = paletteCss(palette);
      expect(parseVars(css)).toEqual(expected[palette]);
      expect(
        css.endsWith(
          "\nhtml,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
        ),
      ).toBe(true);
    }
  });

  it("joins opt-in kit CSS and JS cleanly without stray separators", () => {
    const issues = kitAssets(["issues"]);
    const slides = kitAssets(["slides"]);
    const both = kitAssets(["issues", "slides"]);
    const coreLen = issues.css.indexOf("\n.card{");
    expect(coreLen).toBeGreaterThan(0);
    const issuesOnly = issues.css.slice(coreLen);
    const slidesOnly = slides.css.slice(coreLen);
    expect(both.css).toBe(issues.css + slidesOnly);
    expect(both.css.endsWith(slidesOnly)).toBe(true);
    expect(both.css).toContain(issuesOnly);
    expect(both.js).toBe(slides.js);
    expect(kitAssets(undefined)).toEqual({ css: "", js: "" });
    expect(kitAssets([])).toEqual({ css: "", js: "" });
    expect(ARROW_DEFS).toContain('id="arrow"');
    expect(HTML_KIT_CSS).toContain(".c-gray");
  });

  it("gives nested scrollers one subtle palette-tinted thin scrollbar while the card's own root scroll stays hidden", () => {
    const thumb = "color-mix(in srgb,var(--color-text-tertiary) 45%,transparent)";
    expect(HTML_KIT_CSS).toContain("html{box-sizing:border-box;scrollbar-width:none}");
    expect(HTML_KIT_CSS).toContain("html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}");
    expect(HTML_KIT_CSS).toContain(`*{scrollbar-width:thin;scrollbar-color:${thumb} transparent}`);
    expect(HTML_KIT_CSS).toContain("::-webkit-scrollbar{width:8px;height:8px}");
    expect(HTML_KIT_CSS).toContain(
      `::-webkit-scrollbar-thumb{background:${thumb} padding-box;border:2px solid transparent;border-radius:8px}`,
    );
  });
});
