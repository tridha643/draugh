export const GEO_KINDS = [
  "triangle",
  "hexagon",
  "pentagon",
  "octagon",
  "star",
  "rhombus",
  "rhombus-2",
  "trapezoid",
  "arrow-right",
  "arrow-left",
  "arrow-up",
  "arrow-down",
  "oval",
  "cloud",
  "heart",
  "check-box",
  "x-box",
  "note",
] as const;
export type GeoKind = (typeof GEO_KINDS)[number];
const CLOSED_KINDS = ["rect", "diamond", "ellipse", ...GEO_KINDS] as const;
export type Outline = (typeof CLOSED_KINDS)[number];
export const STROKE_STYLES = ["smooth", "sketchy", "dashed", "dotted", "flow", "none"] as const;
export const FILL_STYLES = [
  "none",
  "hachure",
  "cross-hatch",
  "solid",
  "semi",
  "pattern",
  "fill",
  "lined-fill",
] as const;
export const ARROWHEADS = ["arrow", "bar", "diamond", "dot", "inverted", "none", "pipe", "square", "triangle"] as const;
export const TEXT_ALIGNS = ["start", "middle", "end"] as const;
export const ROUGH_KINDS = [...CLOSED_KINDS, "line", "arrow"] as const;
export const PRIMITIVE_KINDS = ["frame", ...ROUGH_KINDS, "text"] as const;

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly w: number;
  readonly h: number;
}

export interface Bounds extends Point, Size {}
