/** Board values the server and the web app share. Web code imports this file, so it must not import `effect` or `node:`. */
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

/** Sticky-note paper tone; absent means `default`. */
export const MARK_TONES = ["default", "butter", "rose", "mist", "sage"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type MarkTone = (typeof MARK_TONES)[number];

/** Canvas object kinds a sticky note can pin to. */
export const MARK_TARGET_KINDS = ["card", "shape", "frame", "edge", "primitive"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type MarkTargetKind = (typeof MARK_TARGET_KINDS)[number];

/** `auto` cards grow and shrink to their content; `fixed` (and an absent mode on older boards) keep their height. */
export const HEIGHT_MODES = ["auto", "fixed"] as const;
export type HeightMode = (typeof HEIGHT_MODES)[number];

export const LINE_ROUTINGS = ["straight", "curved", "elbow"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type LineRouting = (typeof LINE_ROUTINGS)[number];

/** The eight perimeter snap ports of a bindable item, clockwise from the top. */
export const SNAP_ANCHORS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type SnapAnchor = (typeof SNAP_ANCHORS)[number];

/** What a line or arrow endpoint is glued to: a card, a grouping frame, or a closed ink shape. */
export const BIND_TARGET_KINDS = ["card", "shape", "frame"] as const;
/** @public Imported by web/src, which Fallow does not scan. */
export type BindTargetKind = (typeof BIND_TARGET_KINDS)[number];

export const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
/** Agent cobalt; human crimson (`--mark-human`, `--mark-human-light`) is reserved for the human's pen. */
export const AGENT_COLOR = "#2f3cff";

/** Default sticky-note footprint in world units. */
export const NOTE_BOX = { w: 208, h: 72 } as const;
/** World-unit bounds a human may drag a sticky note to. */
export const NOTE_SIZE_BOUNDS = { w: { minimum: 140, maximum: 720 }, h: { minimum: 64, maximum: 900 } } as const;
