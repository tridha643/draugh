// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";
import { EMPTY_BOARD } from "../engine/sampleBoard";
import type { Board } from "../types";
import { useCanvasRenderers } from "./useCanvasRenderers";

const marked: Board = {
  ...EMPTY_BOARD,
  marks: [{ id: "local-1", label: "#1", cardId: null, status: "open" }],
};

function Canvas({ board, loaded }: { board: Board; loaded: boolean }) {
  const { ink, loading } = useCanvasRenderers({ board, loaded, readonly: false }, "note");
  return createElement("div", { inert: loading, "data-ink": Boolean(ink) });
}

it.each([true, false])("only blocks on ink during initial load (already interactive: %s)", (interactive) => {
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => root.unmount());

  // Both updates commit before the dynamic import can resolve.
  flushSync(() => root.render(createElement(Canvas, { board: EMPTY_BOARD, loaded: interactive })));
  flushSync(() => root.render(createElement(Canvas, { board: marked, loaded: true })));
  expect(host.firstElementChild?.getAttribute("data-ink")).toBe("false");
  expect(host.firstElementChild?.hasAttribute("inert")).toBe(!interactive);
});
