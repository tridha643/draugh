/** Additional closed shapes. Names follow tldraw's geo styles, with a separate sticky note. */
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

type Vertex = readonly [number, number];
type Polygon = ReadonlyArray<Vertex>;

/** Coordinates in a 100 × 100 box, scaled to the shape's actual bounds by the renderer. */
const box: Polygon = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
];
const arrow: Polygon = [
  [0, 28],
  [58, 28],
  [58, 0],
  [100, 50],
  [58, 100],
  [58, 72],
  [0, 72],
];
const slant: Polygon = [
  [24, 0],
  [100, 0],
  [76, 100],
  [0, 100],
];

export const OUTLINES = {
  triangle: [
    [50, 0],
    [100, 100],
    [0, 100],
  ],
  hexagon: [
    [25, 0],
    [75, 0],
    [100, 50],
    [75, 100],
    [25, 100],
    [0, 50],
  ],
  pentagon: [
    [50, 0],
    [100, 38],
    [81, 100],
    [19, 100],
    [0, 38],
  ],
  octagon: [
    [29, 0],
    [71, 0],
    [100, 29],
    [100, 71],
    [71, 100],
    [29, 100],
    [0, 71],
    [0, 29],
  ],
  star: [
    [50, 0],
    [64, 35],
    [100, 38],
    [72, 62],
    [81, 100],
    [50, 79],
    [19, 100],
    [28, 62],
    [0, 38],
    [36, 35],
  ],
  rhombus: slant,
  "rhombus-2": slant.map(([x, y]) => [100 - x, y]),
  trapezoid: [
    [22, 0],
    [78, 0],
    [100, 100],
    [0, 100],
  ],
  "arrow-right": arrow,
  "arrow-left": arrow.map(([x, y]) => [100 - x, y]),
  "arrow-up": arrow.map(([x, y]) => [y, 100 - x]),
  "arrow-down": arrow.map(([x, y]) => [y, x]),
  oval: [
    [20, 0],
    [80, 0],
    [88, 4],
    [94, 14],
    [98, 28],
    [100, 50],
    [98, 72],
    [94, 86],
    [88, 96],
    [80, 100],
    [20, 100],
    [12, 96],
    [6, 86],
    [2, 72],
    [0, 50],
    [2, 28],
    [6, 14],
    [12, 4],
  ],
  cloud: [
    [14, 81],
    [4, 76],
    [0, 65],
    [1, 52],
    [7, 43],
    [14, 40],
    [13, 28],
    [18, 17],
    [26, 12],
    [34, 14],
    [39, 5],
    [49, 0],
    [58, 2],
    [65, 9],
    [68, 17],
    [77, 14],
    [85, 19],
    [89, 30],
    [88, 39],
    [96, 44],
    [100, 55],
    [99, 68],
    [94, 77],
    [87, 81],
    [81, 81],
    [77, 91],
    [69, 96],
    [60, 95],
    [55, 91],
    [48, 98],
    [40, 100],
    [31, 97],
    [26, 90],
    [24, 84],
  ],
  heart: [
    [50, 100],
    [27, 74],
    [10, 53],
    [2, 38],
    [0, 25],
    [4, 12],
    [12, 3],
    [24, 0],
    [35, 2],
    [44, 8],
    [50, 18],
    [56, 8],
    [65, 2],
    [76, 0],
    [88, 3],
    [96, 12],
    [100, 25],
    [98, 38],
    [90, 53],
    [73, 74],
  ],
  "check-box": box,
  "x-box": box,
  note: [
    [0, 0],
    [100, 0],
    [100, 80],
    [80, 100],
    [0, 100],
  ],
} satisfies Record<GeoKind, Polygon>;

/** Intersect the ray from the center with each edge, including indented edges such as a star's. */
const polygonReach = (points: Polygon, dx: number, dy: number): number => {
  let [ax, ay] = points.at(-1) ?? [0, 0];
  let reach = 1;
  for (const [bx, by] of points) {
    const ex = bx - ax;
    const ey = by - ay;
    const cross = dx * ey - dy * ex;
    const t = ((ax - 50) * dy - (ay - 50) * dx) / cross;
    if (t >= 0 && t <= 1) {
      const distance = ((ax - 50) * ey - (ay - 50) * ex) / cross / 50;
      if (distance > 0) reach = Math.min(reach, distance);
    }
    ax = bx;
    ay = by;
  }
  return reach;
};

/** Distance to a port as a fraction of the box's half-extents, shared by server and browser. */
export const portReach = (kind: Outline, { x, y }: { readonly x: number; readonly y: number }): number => {
  if (kind === "rect") return 1;
  if (kind === "ellipse") return x && y ? Math.SQRT1_2 : 1;
  if (kind === "diamond") return x && y ? 0.5 : 1;
  return polygonReach(OUTLINES[kind], x, y);
};

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly w: number;
  readonly h: number;
}

export interface Bounds extends Point, Size {}
