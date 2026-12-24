// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { trackInstantUi } from "./device";

it("marks the page instant after a key press until the next pointer press", () => {
  const instant = (): boolean => document.documentElement.hasAttribute("data-instant");
  trackInstantUi();

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "H", ctrlKey: true, shiftKey: true }));
  expect(instant()).toBe(true);
  window.dispatchEvent(new Event("pointerdown"));
  expect(instant()).toBe(false);
});
