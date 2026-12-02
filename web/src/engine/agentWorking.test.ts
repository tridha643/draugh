import { describe, expect, it } from "vitest";
import type { Card, Mark } from "../types";
import { agentWorkingIds } from "./agentWorking";

const card = (id: string, extra: Partial<Card> = {}): Card => ({ id, kind: "md", title: id, rev: 1, frame: { x: 0, y: 0, w: 100, h: 100 }, ...extra }) as Card;
const mark = (cardId: string | null, status: Mark["status"]): Mark => ({ id: `m-${cardId}-${status}`, label: "#1", cardId, status });

describe("agentWorkingIds", () => {
  it("lights cards with a working mark, a hydrating X post, or a fresh agent write", () => {
    const cards = [card("a"), card("b"), card("x", { x: { url: "", author: { name: "", handle: "" }, text: "", mediaUrls: [], pending: true } }), card("w"), card("idle")];
    const marks = [mark("a", "working"), mark("b", "seen"), mark("idle", "addressed"), mark(null, "working"), mark("gone", "working")];
    expect([...agentWorkingIds(cards, marks, new Set(["w", "gone"]))]).toEqual(["a", "x", "w"]);
  });

  it("is empty on an idle board", () => {
    expect(agentWorkingIds([card("a")], [mark("a", "addressed")], new Set()).size).toBe(0);
  });
});
