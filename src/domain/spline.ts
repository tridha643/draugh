interface Line {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly waypoints?: readonly { readonly x: number; readonly y: number }[];
}

/** Cubic tangents stay within each segment's bounds, so its knots determine the extents. */
export function waypointBounds(line: Line) {
  const points = line.waypoints ?? [];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(line.x1, line.x2, ...xs);
  const y = Math.min(line.y1, line.y2, ...ys);
  return { x, y, w: Math.max(line.x1, line.x2, ...xs) - x, h: Math.max(line.y1, line.y2, ...ys) - y };
}
