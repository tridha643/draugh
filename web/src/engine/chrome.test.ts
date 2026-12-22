import { describe, expect, it } from "vitest";
import type { Board } from "../types";
import { bottomRowStacks, connectionNotice, isBoardEmpty, originTowardTrigger, phoneRowStacks, stageCramped } from "./chrome";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };

describe("phoneRowStacks", () => {
  it("keeps both toolbars on one row until they no longer fit side by side", () => {
    expect(phoneRowStacks(402, 210, 120)).toBe(false);
    expect(phoneRowStacks(358, 210, 120)).toBe(false);
    expect(phoneRowStacks(357, 210, 120)).toBe(true);
  });
});

describe("bottomRowStacks", () => {
  it("keeps one row while the centered dock clears both side controls", () => {
    expect(bottomRowStacks(1280, 221, 237, 151)).toBe(false);
    expect(bottomRowStacks(900, 221, 237, 151)).toBe(false);
    expect(bottomRowStacks(743, 221, 237, 151)).toBe(false);
  });

  it("stacks once the dock would touch the wider side control", () => {
    expect(bottomRowStacks(742, 221, 237, 151)).toBe(true);
    expect(bottomRowStacks(390, 221, 237, 151)).toBe(true);
  });

  it("stacks sooner as pinned tools widen the dock", () => {
    expect(bottomRowStacks(900, 221, 237, 151)).toBe(false);
    expect(bottomRowStacks(900, 420, 237, 151)).toBe(true);
  });

  it("measures against whichever side control is wider", () => {
    expect(bottomRowStacks(700, 221, 120, 151)).toBe(false);
    expect(bottomRowStacks(700, 221, 120, 237)).toBe(true);
  });
});

describe("isBoardEmpty", () => {
  it("is true only when nothing at all is on the board", () => {
    expect(isBoardEmpty(EMPTY)).toBe(true);
    expect(isBoardEmpty({ ...EMPTY, primitives: [] })).toBe(true);
    expect(isBoardEmpty({ ...EMPTY, frames: [{ id: "f", name: "Group", x: 0, y: 0, w: 10, h: 10 }] })).toBe(false);
    expect(isBoardEmpty({ ...EMPTY, marks: [{ id: "m1", label: "#m1", cardId: null, status: "open" }] })).toBe(false);
    expect(isBoardEmpty({ ...EMPTY, ink: [{ id: "i", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 1, y2: 1 }] as Board["ink"] })).toBe(false);
  });
});

describe("connectionNotice", () => {
  it("stays quiet while live or on the first connect", () => {
    expect(connectionNotice("live", 0)).toBeNull();
    expect(connectionNotice("connecting", 0)).toBeNull();
  });

  it("names a dropped link and counts the edits waiting on it", () => {
    expect(connectionNotice("reconnecting", 0)).toEqual({ tone: "retry", text: "Reconnecting…" });
    expect(connectionNotice("reconnecting", 1)).toEqual({ tone: "retry", text: "Reconnecting · 1 edit waiting" });
    expect(connectionNotice("reconnecting", 3)).toEqual({ tone: "retry", text: "Reconnecting · 3 edits waiting" });
  });

  it("reports writes still waiting after the link is back", () => {
    expect(connectionNotice("live", 2)).toEqual({ tone: "retry", text: "Saving 2 edits…" });
  });

  it("tells a refused reader about access, not the network", () => {
    expect(connectionNotice("denied", 0)?.text).toContain("No access");
  });

  it("says plainly when the board never loaded", () => {
    expect(connectionNotice("offline", 0)?.tone).toBe("offline");
    expect(connectionNotice("offline", 4)?.text).toContain("not saved");
  });
});

describe("originTowardTrigger", () => {
  it("points at the trigger's center, measured from the popover's left edge", () => {
    expect(originTowardTrigger(200, 500, 500)).toBe(100);
    expect(originTowardTrigger(200, 500, 460)).toBe(60);
    expect(originTowardTrigger(200, 500, 560)).toBe(160);
  });

  it("stays inside the popover when the trigger sits beyond its edge", () => {
    expect(originTowardTrigger(200, 500, 100)).toBe(0);
    expect(originTowardTrigger(200, 500, 900)).toBe(200);
  });
});

describe("stageCramped", () => {
  it("is never cramped without a drawer", () => {
    expect(stageCramped(360, false, null)).toBe(false);
    expect(stageCramped(800, true, null)).toBe(false);
  });

  it("leaves room for a popover beside a drawer on a wide board", () => {
    expect(stageCramped(1280, true, "timeline")).toBe(false);
    expect(stageCramped(900, true, "timeline")).toBe(false);
    expect(stageCramped(700, false, "activity")).toBe(false);
  });

  it("makes the drawer and the popovers take turns once the stage is too narrow", () => {
    expect(stageCramped(390, false, "activity")).toBe(true);
    expect(stageCramped(640, false, "timeline")).toBe(true);
    expect(stageCramped(880, true, "timeline")).toBe(true);
    expect(stageCramped(880, true, "activity")).toBe(false);
  });
});
