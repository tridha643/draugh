import { describe, expect, it } from "vitest";
import { anchorOnBoundary, edgeAt, edgeBendAt, edgeGeometry, facingSides, lineagePath, polylineDistance } from "./edgeGeometry";
import { clearEdgePathCacheForTests, edgeHead, edgePathCacheStatsForTests, edgePaths, edgeSeed, edgeShaft } from "./edgePaths";
import { noteAnchor } from "./notePlacement";
import { noteLeader } from "./noteLeader";
import { arrowHead } from "./linePath";

const a = { x: 0, y: 0, w: 200, h: 100 };
const right = { x: 400, y: 20, w: 100, h: 100 };
const below = { x: 20, y: 400, w: 160, h: 80 };

describe("anchorOnBoundary", () => {
  it("lands on the frame edge along the ray to the target", () => {
    expect(anchorOnBoundary(a, { x: 1000, y: 50 })).toEqual({ x: 200, y: 50 });
    expect(anchorOnBoundary(a, { x: 100, y: -500 })).toEqual({ x: 100, y: 0 });
  });

  it("hits a corner-adjacent edge for diagonal rays", () => {
    const p = anchorOnBoundary(a, { x: 300, y: 250 });
    const onVertical = Math.abs(p.x - 200) < 1e-9 && p.y >= 0 && p.y <= 100;
    const onHorizontal = Math.abs(p.y - 100) < 1e-9 && p.x >= 0 && p.x <= 200;
    expect(onVertical || onHorizontal).toBe(true);
  });

  it("returns the center when the target is the center", () => {
    expect(anchorOnBoundary(a, { x: 100, y: 50 })).toEqual({ x: 100, y: 50 });
  });
});

const cubicY = (p: ReturnType<typeof lineagePath>, t: number): number =>
  (1 - t) ** 3 * p.start.y + 3 * (1 - t) ** 2 * t * p.c1.y + 3 * (1 - t) * t ** 2 * p.c2.y + t ** 3 * p.end.y;

describe("lineagePath handle clamp", () => {
  it("sizes the handle from the travel-axis gap, so a diagonal short hop never dips below its target edge", () => {
    const to = { x: 150, y: 160, w: 200, h: 100 };
    expect(facingSides(a, to)).toEqual(["bottom", "top"]);
    const path = lineagePath(a, to);
    expect(path.start).toEqual({ x: 100, y: 100 });
    expect(path.end).toEqual({ x: 250, y: 160 });
    expect(path.c1).toEqual({ x: 100, y: 133 });
    expect(path.c2).toEqual({ x: 250, y: 127 });
    for (let t = 0; t <= 1; t += 0.05) {
      const y = cubicY(path, t);
      expect(y).toBeGreaterThanOrEqual(100 - 1e-9);
      expect(y).toBeLessThanOrEqual(160 + 1e-9);
    }
  });

  it("never lets a tiny gap's handle pass the other card, and caps long ones at 160", () => {
    const tiny = lineagePath(a, { x: 50, y: 110, w: 200, h: 100 });
    expect(tiny.c1.y).toBe(110);
    expect(tiny.c2.y).toBe(100);
    const far = lineagePath(a, { x: 0, y: 1100, w: 200, h: 100 });
    expect(far.c1.y).toBe(260);
    expect(lineagePath(a, { x: 0, y: 140, w: 200, h: 100 }).c1.y).toBe(122);
  });

  it("uses the horizontal gap for side-by-side cards", () => {
    const path = lineagePath(a, { x: 400, y: 300, w: 100, h: 100 });
    expect(path.c1).toEqual({ x: 310, y: 50 });
    expect(path.c2).toEqual({ x: 290, y: 350 });
  });
});

describe("lineagePath", () => {
  it("keeps a lower branch in the column gutter, clear of the first child", () => {
    const upper = { x: 320, y: 0, w: 200, h: 300 };
    const lower = { ...upper, y: 420 };
    for (const [from, to] of [[a, lower], [lower, a]] as const) {
      const path = edgeGeometry(from, to);
      for (const point of path.samples) {
        expect(point.x).toBeGreaterThanOrEqual(a.x + a.w);
        expect(point.x).toBeLessThanOrEqual(upper.x);
      }
      expect(edgePaths(from, to, { id: "branch" }, 8).shaft).toBe(path.d);
    }
    expect(edgeGeometry(a, lower, { routing: "elbow" }).start).toEqual({ x: 100, y: 100 });
  });

  it("connects facing sides horizontally", () => {
    expect(facingSides(a, right)).toEqual(["right", "left"]);
    const path = lineagePath(a, right);
    expect(path.start).toEqual({ x: 200, y: 50 });
    expect(path.end).toEqual({ x: 400, y: 70 });
    expect(path.d.startsWith("M 200 50 C")).toBe(true);
    expect(path.c1.x).toBeGreaterThan(path.start.x);
    expect(path.c2.x).toBeLessThan(path.end.x);
  });

  it("switches to vertical when cards are stacked", () => {
    expect(facingSides(a, below)).toEqual(["bottom", "top"]);
    const path = lineagePath(a, below);
    expect(path.start).toEqual({ x: 100, y: 100 });
    expect(path.end).toEqual({ x: 100, y: 400 });
    expect(path.c1.y).toBeGreaterThan(100);
  });

  it("reverses direction when the target is to the left", () => {
    expect(facingSides(right, a)).toEqual(["left", "right"]);
  });

  it("arrow head tip sits on the end point", () => {
    expect(arrowHead({ x: 10, y: 10 }, { x: 0, y: 10 })).toContain("L 10 10");
  });
});

describe("margin note anchors", () => {
  it("travels with the card", () => {
    const note = { dx: 24, dy: 10 };
    expect(noteAnchor(a, note)).toEqual({ x: 224, y: 10 });
    expect(noteAnchor({ ...a, x: 50, y: 50 }, note)).toEqual({ x: 274, y: 60 });
  });

  it("leader starts on the right edge, clamped to the card's height", () => {
    expect(noteLeader(a, { dx: 40, dy: 500 }).from).toEqual({ x: 200, y: 100 });
    expect(noteLeader(a, { dx: 40, dy: -30 }).from).toEqual({ x: 200, y: 0 });
  });
});

describe("edgeAt", () => {
  const frames = new Map([
    ["a", { x: 0, y: 0, w: 100, h: 100 }],
    ["b", { x: 400, y: 0, w: 100, h: 100 }],
  ]);
  const edges = [{ id: "a->b", from: "a", to: "b" }];
  it("hits the connector between two cards and misses empty floor", () => {
    expect(edgeAt(frames, edges, { x: 250, y: 50 }, 4)).toBe("a->b");
    expect(edgeAt(frames, edges, { x: 250, y: 200 }, 4)).toBeNull();
    expect(edgeAt(frames, [{ id: "x", from: "a", to: "gone" }], { x: 250, y: 50 }, 4)).toBeNull();
  });
});

const moveCard = (f: typeof a, dx: number, dy: number) => ({ ...f, x: f.x + dx, y: f.y + dy });
const segments = (d: string): number => (d.match(/M/g) ?? []).length;

describe("edgeGeometry routings", () => {
  it("defaults to the auto cubic, identical to lineagePath", () => {
    const geo = edgeGeometry(a, right);
    const legacy = lineagePath(a, right);
    expect(geo.d).toBe(legacy.d);
    expect(geo.tangentFrom).toEqual(legacy.c2);
    expect(geo.start).toEqual({ x: 200, y: 50 });
    expect(geo.end).toEqual({ x: 400, y: 70 });
    expect(geo.mid).toEqual({ x: 300, y: 60 });
  });

  it("straight runs center-to-center between the card boundaries", () => {
    const geo = edgeGeometry(a, right, { routing: "straight" });
    expect(geo.d).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/);
    expect(geo.start.x).toBe(200);
    expect(geo.end.x).toBe(400);
    expect(geo.tangentFrom).toEqual(geo.start);
    expect(geo.samples).toHaveLength(2);
  });

  it("elbow goes horizontal-vertical-horizontal between side-by-side cards", () => {
    const geo = edgeGeometry(a, right, { routing: "elbow" });
    expect(geo.samples).toEqual([
      { x: 200, y: 50 },
      { x: 300, y: 50 },
      { x: 300, y: 70 },
      { x: 400, y: 70 },
    ]);
    expect(geo.d).toBe("M 200 50 L 300 50 L 300 70 L 400 70");
    expect(geo.tangentFrom).toEqual({ x: 300, y: 70 });
    expect(geo.mid).toEqual({ x: 300, y: 60 });
  });

  it("elbow goes vertical-horizontal-vertical between stacked cards, and a bend slides its middle segment", () => {
    const geo = edgeGeometry(a, below, { routing: "elbow", bend: { x: 99, y: 20 } });
    expect(geo.samples).toEqual([
      { x: 100, y: 100 },
      { x: 100, y: 270 },
      { x: 100, y: 270 },
      { x: 100, y: 400 },
    ]);
    const slid = edgeGeometry(a, right, { routing: "elbow", bend: { x: -40, y: 99 } });
    expect(slid.samples[1]).toEqual({ x: 260, y: 50 });
    expect(slid.mid).toEqual({ x: 260, y: 60 });
  });

  it("elbow falls back to the earlier corner when the last corner sits on the end", () => {
    const geo = edgeGeometry(a, right, { routing: "elbow", bend: { x: 100, y: 0 } });
    expect(geo.samples[2]).toEqual(geo.end);
    expect(geo.tangentFrom).toEqual({ x: 400, y: 50 });
  });
});

describe("edge bend midpoint math", () => {
  it("passes the curve through straight midpoint + bend, with control point at midpoint + 2·bend", () => {
    const geo = edgeGeometry(a, right, { bend: { x: 10, y: -40 } });
    expect(geo.mid).toEqual({ x: 310, y: 20 });
    expect(geo.tangentFrom).toEqual({ x: 320, y: -20 });
    expect(geo.d).toBe("M 200 50 Q 320 -20 400 70");
    const onCurve = geo.samples[12]!;
    expect(onCurve.x).toBeCloseTo(310);
    expect(onCurve.y).toBeCloseTo(20);
  });

  it("edgeBendAt inverts the midpoint, so dropping the handle at p puts the curve through p", () => {
    const p = { x: 333, y: -12 };
    const bend = edgeBendAt(a, right, p);
    expect(bend).toEqual({ x: 33, y: -72 });
    expect(edgeGeometry(a, right, { bend }).mid).toEqual(p);
    expect(edgeGeometry(a, right, { routing: "curved", bend }).mid).toEqual(p);
  });

  it("stays attached to both card boundaries and keeps its offset when either card moves", () => {
    const bend = { x: 0, y: -60 };
    const moved = moveCard(a, -100, 40);
    const geo = edgeGeometry(moved, right, { bend });
    expect(geo.start).toEqual({ x: 100, y: 90 });
    expect(geo.end).toEqual({ x: 400, y: 70 });
    expect(geo.mid).toEqual({ x: 250, y: 80 - 60 });
  });

  it("ignores the bend on straight edges and falls back to the start when the control sits on the end", () => {
    expect(edgeGeometry(a, right, { routing: "straight", bend: { x: 50, y: 50 } }).d).toBe(edgeGeometry(a, right, { routing: "straight" }).d);
    const degenerate = edgeGeometry(a, right, { bend: { x: 50, y: 5 } });
    expect(degenerate.tangentFrom).toEqual(degenerate.start);
  });
});

describe("edgePaths styles", () => {
  const edge = { id: "a->b" };

  it("smooth is one crisp vector shaft plus a chevron head", () => {
    const paths = edgePaths(a, right, edge, 7);
    expect(paths.shaft).toBe(lineagePath(a, right).d);
    expect(paths.head).toBe(arrowHead({ x: 400, y: 70 }, lineagePath(a, right).c2, 7));
    expect(paths.mid).toEqual({ x: 300, y: 60 });
    expect(edgePaths(a, right, { ...edge, routing: "elbow" }, 7).shaft).toBe("M 200 50 L 300 50 L 300 70 L 400 70");
  });

  it("sketchy is a deterministic roughjs double stroke seeded by the edge id", () => {
    const sketchy = edgePaths(a, right, { ...edge, style: "sketchy" }, 7);
    const again = edgePaths(a, right, { ...edge, style: "sketchy" }, 7);
    const other = edgePaths(a, right, { id: "c->d", style: "sketchy" }, 7);
    expect(sketchy).toEqual(again);
    expect(sketchy.shaft).not.toBe(other.shaft);
    expect(sketchy.shaft).not.toBe(edgePaths(a, right, edge, 7).shaft);
    expect(segments(sketchy.shaft)).toBeGreaterThanOrEqual(2);
    expect(segments(sketchy.head)).toBeGreaterThanOrEqual(4);
    expect(sketchy.mid).toEqual({ x: 300, y: 60 });
  });

  it("sketchy follows every routing and the bend", () => {
    for (const routing of ["straight", "curved", "elbow"] as const) {
      expect(edgePaths(a, right, { ...edge, style: "sketchy", routing }, 7).shaft.length).toBeGreaterThan(0);
    }
    expect(edgePaths(a, right, { ...edge, style: "sketchy", bend: { x: 0, y: -50 } }, 7).mid).toEqual({ x: 300, y: 10 });
  });

  it("edgeSeed is a stable positive int", () => {
    expect(edgeSeed("a->b")).toBe(edgeSeed("a->b"));
    expect(edgeSeed("a->b")).not.toBe(edgeSeed("b->a"));
    for (const id of ["", "x", "hero->brief"]) {
      const seed = edgeSeed(id);
      expect(Number.isInteger(seed) && seed > 0 && seed < 2 ** 31).toBe(true);
    }
  });
});

describe("edge hit-testing follows the routing", () => {
  const frames = new Map([
    ["a", a],
    ["b", right],
  ]);

  it("hits the elbow's vertical segment only when routed elbow", () => {
    const p = { x: 300, y: 55 };
    expect(edgeAt(frames, [{ id: "e", from: "a", to: "b", routing: "elbow" }], { x: 302, y: 62 }, 3)).toBe("e");
    expect(edgeAt(frames, [{ id: "e", from: "a", to: "b", routing: "elbow", bend: { x: 60, y: 0 } }], p, 3)).toBeNull();
  });

  it("hits a bent curve at its new midpoint", () => {
    const bent = [{ id: "e", from: "a", to: "b", bend: { x: 0, y: -80 } }];
    expect(edgeAt(frames, bent, { x: 300, y: -20 }, 2)).toBe("e");
    expect(edgeAt(frames, bent, { x: 300, y: 60 }, 2)).toBeNull();
  });

  it("polylineDistance measures to the nearest segment", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(polylineDistance(pts, { x: 5, y: 3 })).toBe(3);
    expect(polylineDistance(pts, { x: 14, y: 5 })).toBe(4);
    expect(polylineDistance([{ x: 1, y: 1 }], { x: 0, y: 0 })).toBe(Infinity);
  });
});

describe("edgePaths LRU cache", () => {
  it("caches sketchy and smooth edge paths by geometry and invalidates on frame, bend, or headSize changes", () => {
    clearEdgePathCacheForTests();
    const edge = { id: "a->b", style: "sketchy" as const, routing: "curved" as const };
    const first = edgePaths(a, right, edge, 7);
    const second = edgePaths(a, right, edge, 7);
    expect(second).toBe(first);
    expect(edgePathCacheStatsForTests()).toEqual({ hits: 1, misses: 1, size: 1 });

    const moved = edgePaths(moveCard(a, 10, 0), right, edge, 7);
    expect(moved).not.toBe(first);
    expect(edgePathCacheStatsForTests()).toEqual({ hits: 1, misses: 2, size: 2 });

    const zoomed = edgePaths(a, right, edge, 14);
    expect(zoomed).not.toBe(first);
    expect(edgePathCacheStatsForTests().misses).toBe(3);

    const smooth1 = edgePaths(a, right, { id: "s1", routing: "curved" }, 7);
    const smooth2 = edgePaths(a, right, { id: "s2", routing: "curved" }, 7);
    expect(smooth2).toBe(smooth1);
  });
});

describe("edgeShaft + edgeHead zoom separation", () => {
  const styles = [undefined, "smooth", "sketchy", "dashed", "dotted", "flow", "none"] as const;
  const routings = ["curved", "straight", "elbow"] as const;

  it("matches edgePaths output across every style, routing, bend, and zoom headSize", () => {
    clearEdgePathCacheForTests();
    for (const style of styles) {
      for (const routing of routings) {
        const edge = {
          id: `e-${style ?? "default"}-${routing}`,
          style,
          routing,
          bend: routing === "curved" ? { x: 12, y: -30 } : undefined,
        };
        const shaft = edgeShaft(a, right, edge);
        for (const headSize of [3.5, 7, 14, 28]) {
          const combined = { shaft: shaft.shaft, mid: shaft.mid, ...edgeHead(shaft, headSize) };
          expect(combined).toEqual(edgePaths(a, right, edge, headSize));
        }
      }
    }
  });

  it("keeps shaft invariant and updates head and dashes across zoom levels without mutating the shaft", () => {
    const sketchyShaft = edgeShaft(a, right, { id: "s-zoom", style: "sketchy", routing: "curved" });
    const nearHead = edgeHead(sketchyShaft, 7 / 2);
    const farHead = edgeHead(sketchyShaft, 7 / 0.5);
    expect(nearHead.head).not.toBe(farHead.head);
    expect(sketchyShaft.shaft.length).toBeGreaterThan(0);

    const dashedShaft = edgeShaft(a, right, { id: "d-zoom", style: "dashed", routing: "curved" });
    const dashedNear = edgeHead(dashedShaft, 7 / 2);
    const dashedFar = edgeHead(dashedShaft, 7 / 0.5);
    expect(dashedNear.dash).not.toBe(dashedFar.dash);

    const dottedShaft = edgeShaft(a, right, { id: "dot-zoom", style: "dotted", routing: "straight" });
    const dottedNear = edgeHead(dottedShaft, 7 / 2);
    const dottedFar = edgeHead(dottedShaft, 7 / 0.5);
    expect(dottedNear.dash).toMatch(/^0 /);
    expect(dottedFar.dash).toMatch(/^0 /);
    expect(dottedNear.dash).not.toBe(dottedFar.dash);

    const flowShaft = edgeShaft(a, right, { id: "f-zoom", style: "flow", routing: "elbow" });
    const flowNear = edgeHead(flowShaft, 7 / 2);
    const flowFar = edgeHead(flowShaft, 7 / 0.5);
    expect(flowNear.dash).toBeCloseTo(3);
    expect(flowNear.dashOffset).toBeCloseTo(-6);
    expect(flowFar.dash).toBeCloseTo(12);
    expect(flowFar.dashOffset).toBeCloseTo(-24);

    const noneShaft = edgeShaft(a, right, { id: "n-zoom", style: "none", routing: "curved" });
    expect(noneShaft.shaft).toBe("");
    expect(noneShaft.mid).toEqual({ x: 300, y: 60 });
    expect(edgeHead(noneShaft, 7)).toEqual({ head: "" });
  });
});
