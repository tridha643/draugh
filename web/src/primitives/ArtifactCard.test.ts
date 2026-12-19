// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/deskClient";
import type { Card } from "../types";
import { ArtifactCard } from "./ArtifactCard";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

const PLAN: Card = { id: "plan", kind: "html", title: "Plan", rev: 1, order: 0, srcdoc: "<p>x</p>", frame: { x: 0, y: 0, w: 640, h: 300, heightMode: "auto" } };
const noop = (): void => undefined;

it("keeps a measured height for that card on that Board only", () => {
  const onContentHeight = vi.fn();
  const open = (boardId: string) =>
    flushSync(() =>
      root.render(
        createElement(ArtifactCard, {
          key: boardId,
          card: PLAN,
          rank: 0,
          selected: false,
          engaged: false,
          inspecting: false,
          client: new DeskClient("", boardId),
          onExpand: noop,
          onInspect: noop,
          onPicked: noop,
          onFork: noop,
          onEscape: noop,
          onPrompt: noop,
          onNotify: noop,
          onApplied: noop,
          onContentHeight,
        }),
      ),
    );
  open("left");
  const source = host.querySelector("iframe")?.contentWindow;
  window.dispatchEvent(new MessageEvent("message", { data: { type: "desk:height", height: 1200 }, source, origin: "null" }));
  expect(onContentHeight).toHaveBeenCalledWith("plan", 1200);
  onContentHeight.mockClear();
  open("right");
  expect(onContentHeight).not.toHaveBeenCalled();
  open("left");
  expect(onContentHeight).toHaveBeenCalledWith("plan", 1200);
});
