import { expect, it } from "vitest";
import { COMMENT_HINT, ENGAGED_HINT, INSPECT_HINT, RESIZE_HINT, TOOL_HINTS } from "../hooks/toolHints";
import { phoneHint } from "./phoneHint";

it("teaches holding the button for shapes and lines", () => {
  expect(phoneHint("oval", null)).toBe("Drag to draw · hold the button for more shapes");
  expect(phoneHint("cloud", null)).toBe("Drag to draw · hold the button for more shapes");
  expect(phoneHint("line", TOOL_HINTS.line ?? null)).toBe("Drag to draw · hold the button for arrow or line");
});

it("never asks for a key a phone does not have", () => {
  expect(phoneHint("highlighter", TOOL_HINTS.highlighter ?? null)).toBe("Drag to highlight · tap Select to finish");
  expect(phoneHint("select", ENGAGED_HINT)).toBe("Interacting with the card");
  expect(phoneHint("select", INSPECT_HINT)).toBe("Pick an element · tap away to cancel");
  expect(phoneHint("select", COMMENT_HINT)).toBe("Tap an element to comment on · tap away to cancel");
  expect(phoneHint("select", RESIZE_HINT)).toBeNull();
  expect(phoneHint("lasso", TOOL_HINTS.lasso ?? null)).toBe("Loop around items to select");
  expect(phoneHint("select", null)).toBeNull();
});
