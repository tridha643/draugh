// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AgentWorkingLayer } from "./AgentWorking";

afterEach(() => vi.unstubAllGlobals());

it("dithers a working Card without a canvas, which in Safari would make the whole Board a full-size layer", () => {
  const host = document.createElement("div");
  const card = { id: "a", kind: "html", title: "", rev: 1, order: 0, frame: { x: 0, y: 0, w: 90, h: 90, heightMode: "auto" } } as const;
  const render = () => {
    const root = createRoot(host);
    flushSync(() => root.render(createElement(AgentWorkingLayer, {
      cards: [card], states: new Map([["a", "working" as const]]), ranks: new Map(),
    })));
    const seen = [host.querySelectorAll(".agent-working__dither").length, host.querySelectorAll("canvas").length, host.textContent];
    flushSync(() => root.unmount());
    return seen;
  };
  expect(render()).toEqual([1, 0, "Working"]);
  vi.stubGlobal("GestureEvent", class {});
  expect(render()).toEqual([1, 0, "Working"]);
});
