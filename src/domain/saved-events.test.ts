import { expect, it } from "vitest";
import { parseSavedBoardId } from "./saved-events.ts";

it("takes Board ids saved by any version, and nothing else", () => {
  for (const id of ["main", "side_1", "Side.V2", "7", "a".repeat(64)]) expect(parseSavedBoardId(id)).toBe(id);
  for (const raw of ["", ".side", "a b", "side/../x", "side\n", "a".repeat(65)])
    expect(parseSavedBoardId(raw)).toBeNull();
});
