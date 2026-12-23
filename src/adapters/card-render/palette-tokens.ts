import type { Palette } from "../../domain/board.ts";

export const PALETTE_TOKENS = {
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
  readonly content?: Readonly<Record<string, string>>;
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
    bgTertiary: "#191a1c",
    textSecondary: "var(--soft)",
    textTertiary: "var(--faint)",
    borderPrimary: "#383b42",
    info: { bg: "rgba(94, 106, 210, 0.2)", text: "var(--blue-soft)", border: "#6b76ff" },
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
    bgTertiary: "#242526",
    textSecondary: "var(--soft)",
    textTertiary: "var(--faint)",
    borderPrimary: "#3f4043",
    info: { bg: "rgba(148, 157, 245, 0.16)", text: "var(--blue-soft)", border: "var(--blue-soft)" },
    success: { bg: "rgba(63, 185, 80, 0.15)", text: "#5fc48d", border: "#4ac26b" },
    warning: { bg: "rgba(210, 153, 34, 0.15)", text: "#e3b341", border: "#d4a72c" },
    danger: { bg: "rgba(244, 63, 94, 0.16)", text: "var(--mark-human)", border: "var(--mark-human)" },
  },
  claude: {
    scheme: "dark",
    ground: "--ground-claude",
    surface: "--surface-claude",
    ink: "--ink-claude",
    soft: "--soft-claude",
    rule: "--rule-claude",
    accent: "--accent-claude",
    mark: "--mark-human",
    bgTertiary: "#292928",
    textSecondary: "var(--soft-claude)",
    textTertiary: "var(--faint-claude)",
    borderPrimary: "#444443",
    info: { bg: "rgba(121, 169, 235, 0.15)", text: "var(--blue-claude)", border: "var(--blue-claude)" },
    success: { bg: "rgba(115, 195, 100, 0.15)", text: "#73c364", border: "#5da34f" },
    warning: { bg: "rgba(210, 153, 34, 0.15)", text: "#e3b341", border: "#d4a72c" },
    danger: { bg: "rgba(236, 126, 126, 0.15)", text: "#ec7e7e", border: "#d06a68" },
    content: {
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
    },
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

const STATIC_TOKENS = {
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

export const paletteCss = (palette: Palette): string => {
  const role: PaletteRoles = PALETTE_ROLES[palette];
  const vars = [
    ...cssDecls(PALETTE_TOKENS),
    ...deskRoleDecls(role),
    ...sideshowColorDecls(role),
    ...cssDecls(KIT_ACCENTS[role.scheme]),
    ...cssDecls(STATIC_TOKENS),
    ...cssDecls(role.content ?? {}),
    `color-scheme:${role.scheme}`,
  ].join(";");
  return [
    `:root{${vars}}`,
    // why: without `height:auto` and `flow-root` the body hides its content height, and auto cards can't shrink.
    "html,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
  ].join("\n");
};
