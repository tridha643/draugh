// why: web code imports this file, so it must not import `effect` or `node:`.
export const CARD_KINDS = [
  "html",
  "md",
  "diff",
  "shader",
  "x-post",
  "image",
  "code",
  "terminal",
  "json",
  "trace",
] as const;
export type CardKind = (typeof CARD_KINDS)[number];

export const PALETTES = ["light", "peach", "black", "night"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type Palette = (typeof PALETTES)[number];

export const MARK_TONES = ["default", "butter", "rose", "mist", "sage"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type MarkTone = (typeof MARK_TONES)[number];

export const MARK_TARGET_KINDS = ["card", "shape", "frame", "edge", "primitive"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type MarkTargetKind = (typeof MARK_TARGET_KINDS)[number];

export const HEIGHT_MODES = ["auto", "fixed"] as const;
export type HeightMode = (typeof HEIGHT_MODES)[number];

export const LINE_ROUTINGS = ["straight", "curved", "elbow"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type LineRouting = (typeof LINE_ROUTINGS)[number];

export const SNAP_ANCHORS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type SnapAnchor = (typeof SNAP_ANCHORS)[number];

export const BIND_TARGET_KINDS = ["card", "shape", "frame"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type BindTargetKind = (typeof BIND_TARGET_KINDS)[number];

export const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
export const AGENT_COLOR = "#2f3cff";

export const NOTE_BOX = { w: 208, h: 72 } as const;
export const NOTE_SIZE_BOUNDS = { w: { minimum: 140, maximum: 720 }, h: { minimum: 64, maximum: 900 } } as const;
