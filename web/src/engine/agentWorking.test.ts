import { describe, expect, it } from "vitest";
import type { Card, Edge, InkShape, Mark } from "../types";
import { agentCardStates, agentWorkingIds } from "./agentWorking";

const card = (id: string, x = 0, extra: Partial<Card> = {}): Card =>
  ({ id, kind: "md", title: id, rev: 1, frame: { x, y: 0, w: 100, h: 100 }, ...extra }) as Card;
const mark = (cardId: string | null, status: Mark["status"], extra: Partial<Mark> = {}): Mark => ({
  id: `m-${cardId ?? "free"}-${status}`,
  label: "#1",
  cardId,
  status,
  ...extra,
});

describe("agentWorkingIds & agentCardStates", () => {
  it("lights cards with a working mark, a hydrating X post, or a fresh agent write", () => {
    const cards = [
      card("a"),
      card("b", 200),
      card("x", 400, { x: { url: "", author: { name: "", handle: "" }, text: "", mediaUrls: [], pending: true } }),
      card("w", 600),
      card("idle", 800),
    ];
    const marks = [mark("a", "working"), mark("b", "seen"), mark("idle", "addressed"), mark(null, "working"), mark("gone", "working")];
    expect([...agentWorkingIds(cards, marks, new Set(["w", "gone"]))]).toEqual(["a", "x", "w"]);
    expect(Object.fromEntries(agentCardStates(cards, marks, new Set(["a", "w"])))).toEqual({
      a: "working",
      x: "working",
      w: "updated",
    });
  });

  it("traces shape-, arrow-, and edge-pinned working marks back to their cards", () => {
    const cards = [card("c1", 0), card("c2", 300), card("c3", 600), card("c4", 900)];
    const ink: InkShape[] = [
      { id: "sh-rect", kind: "rect", seed: 1, x1: 10, y1: 10, x2: 80, y2: 80, cardId: "c1" },
      {
        id: "sh-arrow",
        kind: "arrow",
        seed: 2,
        x1: 320,
        y1: 50,
        x2: 450,
        y2: 50,
        startBinding: { targetKind: "card", targetId: "c2", anchor: "e" },
      },
      { id: "sh-free-overlap", kind: "rect", seed: 3, x1: 610, y1: 10, x2: 660, y2: 60 },
      {
        id: "sh-arrow-to-shape",
        kind: "arrow",
        seed: 4,
        x1: 650,
        y1: 40,
        x2: 760,
        y2: 40,
        startBinding: { targetKind: "shape", targetId: "sh-free-overlap", anchor: "e" },
      },
    ];
    const edges: Edge[] = [{ id: "c1->c4", from: "c1", to: "c4" }];
    const marks: Mark[] = [
      mark(null, "working", { id: "m1", targetRef: { kind: "shape", id: "sh-rect" } }),
      mark(null, "working", { id: "m2", targetRef: { kind: "shape", id: "sh-arrow" } }),
      mark(null, "working", { id: "m3", targetRef: { kind: "shape", id: "sh-arrow-to-shape" } }),
      mark(null, "working", { id: "m4", targetRef: { kind: "edge", id: "c1->c4" } }),
    ];
    expect([...agentWorkingIds(cards, marks, new Set(), ink, edges)]).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("is empty on an idle board", () => {
    expect(agentWorkingIds([card("a")], [mark("a", "addressed")], new Set()).size).toBe(0);
  });
});
