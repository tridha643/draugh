import { describe, expect, it } from "vitest";
import { TOOL_PINS } from "./dockPins";
import { FIRST_GROUP_TOOLS, phoneExtras, phoneRow, rememberGroupTool } from "./toolGroups";

describe("phone tool groups", () => {
  it("starts with rectangle and arrow, then keeps the last shape and line used", () => {
    expect(phoneRow(FIRST_GROUP_TOOLS)).toEqual(["select", "pen", "rect", "arrow", "note"]);
    const used = (["oval", "line", "pen"] as const).reduce(rememberGroupTool, FIRST_GROUP_TOOLS);
    expect(phoneRow(used)).toEqual(["select", "pen", "oval", "line", "note"]);
  });

  it("remembers a shape from the More shapes picker", () => {
    expect(phoneRow(rememberGroupTool(FIRST_GROUP_TOOLS, "star"))).toEqual(["select", "pen", "star", "arrow", "note"]);
  });

  it("returns the same memory when nothing changed, so rendering settles", () => {
    expect(rememberGroupTool(FIRST_GROUP_TOOLS, "rect")).toBe(FIRST_GROUP_TOOLS);
    expect(rememberGroupTool(FIRST_GROUP_TOOLS, "select")).toBe(FIRST_GROUP_TOOLS);
  });

  it("leaves pinned shapes and lines to their group", () => {
    const pins = TOOL_PINS.filter((pin) => ["rect", "line", "erase"].includes(pin.id));
    expect(phoneExtras(pins).map((pin) => pin.id)).toEqual(["erase"]);
  });
});
