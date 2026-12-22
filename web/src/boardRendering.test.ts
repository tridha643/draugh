// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Minimap } from "./components/Minimap";
import * as inkBounds from "./engine/inkShapeBounds";
import * as minimap from "./engine/minimap";
import { TraceCard } from "./primitives/TraceCard";
import { XPostCard } from "./primitives/XPostCard";
import type { Card, InkShape } from "./types";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("skips collapsed minimap geometry and reopens at the latest camera", () => {
  vi.stubGlobal("localStorage", { getItem: () => "0", setItem: vi.fn() });
  const bounds = vi.spyOn(inkBounds, "inkShapeBounds");
  const glyphs = vi.spyOn(minimap, "minimapInk");
  const render = (x: number) => {
    const ink = Array.from({ length: 100 }, (_, i): InkShape => ({
      id: "i" + i,
      seed: i,
      kind: "rect",
      x1: i,
      y1: 0,
      x2: 120,
      y2: 80,
    }));
    flushSync(() =>
      root.render(
        createElement(Minimap, {
          cards: [],
          frames: [],
          marks: [],
          ink,
          targets: () => null,
          selection: new Set<string>(),
          camera: { x, y: 0, z: 1 },
          viewport: { w: 900, h: 600 },
          onCamera: vi.fn(),
          onGlide: vi.fn(),
        }),
      ),
    );
  };
  render(0);
  render(200);
  expect(bounds).not.toHaveBeenCalled();
  expect(glyphs).not.toHaveBeenCalled();
  flushSync(() => host.querySelector("button")?.click());
  expect(bounds).toHaveBeenCalledTimes(100);
  expect(glyphs).toHaveBeenCalledTimes(100);
  const view = () => host.querySelector<SVGElement>("[data-minimap-view]")?.style.transform;
  const reopened = view();
  expect(reopened).toBeTruthy();
  render(0);
  expect(view()).not.toBe(reopened);
});

it.each(["x-post", "trace"] as const)(
  "hides an old %s revision immediately even if its replacement fails",
  async (kind) => {
    const content =
      kind === "trace"
        ? { title: "previous trace", steps: [] }
        : { text: "previous post", author: { handle: "a", name: "a" } };
    const fetchContent = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ content: JSON.stringify(content) }))
      .mockResolvedValueOnce(new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetchContent);
    const render = (rev: number) => {
      const card: Card = {
        kind,
        rev,
        title: "card",
        id: "p",
        frame: { x: 0, y: 0, w: 300, h: 200, heightMode: "fixed" },
        order: 1,
      };
      const props = { card, rank: 1, selected: false, onExpand: vi.fn(), onContentHeight: vi.fn() };
      flushSync(() =>
        root.render(kind === "trace" ? createElement(TraceCard, props) : createElement(XPostCard, props)),
      );
    };
    render(1);
    await vi.waitFor(() => expect(host.textContent).toContain("previous"));
    render(2);
    expect(host.textContent).not.toContain("previous");
    expect(fetchContent.mock.calls[0]?.[1].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(host.textContent).toContain("Couldn’t load"));
    expect(host.textContent).not.toContain("previous");
  },
);
