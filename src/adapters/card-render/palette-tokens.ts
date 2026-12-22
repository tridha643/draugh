import type { Palette } from "../../domain/board.ts";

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
    // why: without `height:auto` and `flow-root` the body hides its content height, and auto cards can't shrink.
    "html,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
  ].join("\n");
};
