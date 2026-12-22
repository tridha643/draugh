import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape } from "../types";
import { hideStash, restoreStash, stashCards } from "./cardStash";
import { resolveBindings } from "./followBindings";

const card = (id: string, x: number): Card => ({ id, kind: "html", title: id, rev: 1, order: 0, frame: { x, y: 0, w: 200, h: 100 } });
const board = (over: Partial<Board>): Board => ({ cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0, ...over });
const arrow: InkShape = {
  id: "a",
  seed: 1,
  kind: "arrow",
  x1: 200,
  y1: 50,
  x2: 600,
  y2: 50,
  startBinding: { targetKind: "card", targetId: "hero", anchor: "e" },
  endBinding: { targetKind: "card", targetId: "brief", anchor: "w" },
};
const full = board({
  cards: [card("hero", 0), card("brief", 600)],
  edges: [{ id: "brief->hero", from: "brief", to: "hero", routing: "elbow" }],
  ink: [arrow, { id: "s", seed: 2, kind: "stroke", size: 4, points: [[0, 0, 0.5]] }],
});

describe("cardStash", () => {
  it("stashes the cards, their edges and the arrow ends glued to them", () => {
    const stash = stashCards(full, new Set(["hero", "ghost"]));
    expect(stash?.cards.map((c) => c.id)).toEqual(["hero"]);
    expect([...(stash?.ids ?? [])]).toEqual(["hero"]);
    expect(stash?.edges.map((e) => e.id)).toEqual(["brief->hero"]);
    expect(stash?.bindings.get("a")).toEqual({ start: arrow.startBinding });
    expect(stashCards(full, new Set(["ghost"]))).toBeNull();
  });

  it("hides a stash from the board and leaves the board alone without one", () => {
    const stash = stashCards(full, new Set(["hero"]));
    expect(hideStash(full, stash).cards.map((c) => c.id)).toEqual(["brief"]);
    expect(hideStash(full, stash).edges).toEqual([]);
    expect(hideStash(full, null)).toBe(full);
  });

  it("restores cards, edges and loose arrow ends after the delete unbound them", () => {
    const stash = stashCards(full, new Set(["hero"]))!;
    const deleted = resolveBindings(hideStash(full, stash));
    expect(deleted.ink[0]).not.toHaveProperty("startBinding");
    const back = resolveBindings(restoreStash(deleted, stash));
    expect(back.cards.map((c) => c.id).sort()).toEqual(["brief", "hero"]);
    expect(back.edges).toEqual(full.edges);
    expect(back.ink[0]).toMatchObject({ startBinding: arrow.startBinding, endBinding: arrow.endBinding });
    expect(back.ink[1]).toBe(full.ink[1]);
  });

  it("never duplicates a card or edge, drops edges to missing cards, and keeps an end re-glued since", () => {
    const stash = stashCards(full, new Set(["hero"]))!;
    expect(restoreStash(full, stash).cards).toHaveLength(2);
    expect(restoreStash(full, stash).edges).toHaveLength(1);
    const moved = { targetKind: "card", targetId: "brief", anchor: "n" } as const;
    const reglued = board({ ink: [{ ...arrow, startBinding: moved }] });
    const back = restoreStash(reglued, stash);
    expect(back.edges).toEqual([]);
    expect(back.ink[0]).toMatchObject({ startBinding: moved });
  });
});
