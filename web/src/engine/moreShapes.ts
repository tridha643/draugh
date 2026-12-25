import type { MoreShape } from "../types";
import { geoPaths } from "./geo";

export const SHAPE_LABELS: Readonly<Record<MoreShape, string>> = {
  triangle: "Triangle",
  star: "Star",
  hexagon: "Hexagon",
  cloud: "Cloud",
  heart: "Heart",
  pentagon: "Pentagon",
  octagon: "Octagon",
  trapezoid: "Trapezoid",
  rhombus: "Parallelogram right",
  "rhombus-2": "Parallelogram left",
  "arrow-left": "Block arrow left",
  "arrow-up": "Block arrow up",
  "arrow-down": "Block arrow down",
  "arrow-right": "Block arrow right",
  "check-box": "Check box",
  "x-box": "X box",
};
export const MORE_SHAPES = Object.keys(SHAPE_LABELS) as readonly MoreShape[];

const shapeIcon = (kind: MoreShape): string => {
  const { outline, detail } = geoPaths(kind, { x: 3.5, y: 3.5, w: 13, h: 13 });
  return outline + detail;
};
export const SHAPE_ICONS = Object.fromEntries(MORE_SHAPES.map((kind) => [kind, shapeIcon(kind)])) as Readonly<Record<MoreShape, string>>;
