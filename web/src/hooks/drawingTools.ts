import { MORE_SHAPES } from "../engine/moreShapes";
import type { RoughKind, Tool } from "../types";

export const PEN_PX = 5;
export const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = {
  ...Object.fromEntries(MORE_SHAPES.map((kind) => [kind, kind])),
  rect: "rect",
  diamond: "diamond",
  oval: "ellipse",
  line: "line",
  arrow: "arrow",
};

export const AUTO_SELECT: ReadonlySet<Tool> = new Set<Tool>([
  ...MORE_SHAPES,
  "rect",
  "diamond",
  "oval",
  "line",
  "arrow",
  "text",
  "note",
  "frame",
  "autoshape",
]);
