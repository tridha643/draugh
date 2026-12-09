import { describe, expect, it } from "vitest";
import { PALETTES } from "../../domain/board.ts";
import { ARROW_DEFS, HTML_KIT_CSS, PALETTE_TOKENS, kitAssets, kitSummaries, paletteCss } from "./surface-kit.ts";

describe("adapters/http/surface-kit", () => {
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

  it("locks every raw token and generated CSS custom property across all four palettes", () => {
    expect(PALETTE_TOKENS).toEqual({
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
        "--color-background-tertiary": "#18181d",
        "--color-background-info": "rgba(47, 60, 255, 0.18)",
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
        "--color-border-primary": "#363640",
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
        "--color-background-tertiary": "#171838",
        "--color-background-info": "rgba(152, 160, 255, 0.16)",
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
        "--color-border-primary": "#3b3e73",
        "--color-border-secondary": "var(--rule)",
        "--color-border-tertiary": "var(--rule)",
        "--color-border-info": "var(--blue-soft)",
        "--color-border-success": "#4ac26b",
        "--color-border-warning": "#d4a72c",
        "--color-border-danger": "var(--mark-human)",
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
});
