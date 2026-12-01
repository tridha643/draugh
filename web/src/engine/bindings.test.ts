import { describe, expect, it } from "vitest";
import { anchorOnBoundary, arrowHead, facingSides, lineagePath, noteAnchor, noteLeader, noteOffset, edgeAt } from "./bindings";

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

describe("lineagePath", () => {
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

  it("noteOffset inverts noteAnchor", () => {
    const p = { x: 300, y: -40 };
    expect(noteAnchor(a, noteOffset(a, p))).toEqual(p);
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
