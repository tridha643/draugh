// @vitest-environment happy-dom
import { createElement, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Card, Edge, Mark } from "../types";
import { createLiveZoom } from "../engine/liveZoom";
import { edgePaths } from "../engine/edgePaths";
import { livePagesInView, livePagesZoomedOut, nextHydrationBatch } from "../hooks/cardHydration";
import { useBoardState } from "../hooks/useBoardState";
import { TraceStepRow, useOpenRows } from "../primitives/TraceCard";
import { SelectionToolbar } from "./SelectionToolbar";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";
import { LineageLayer, SnapOverlay } from "./WorldOverlays";
import { TOOLTIP_DELAY_MS } from "../engine/tooltipSession";

let root: Root | null = null;

afterEach(() => {
  if (root) {
    flushSync(() => root?.unmount());
    root = null;
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hydrates visible cards in batches before overscan and retains only live frames", () => {
  const view = { x: 0, y: 0, w: 100, h: 100 };
  const cards: Card[] = Array.from({ length: 20 }, (_, i) => ({
    id: String(i), kind: i === 1 ? "image" : "html", title: "", rev: 1, order: i,
    frame: { x: i === 0 ? 110 : i < 15 ? 20 : 500, y: 10, w: 10, h: 10, heightMode: "auto" },
  }));
  const first = nextHydrationBatch(cards, new Set(["16", "removed"]), view, new Set(["18"]));
  expect(first.more).toBe(true);
  expect([...first.ids]).toEqual(["16", "18", ...cards.slice(2, 14).map(c => c.id)]);
  const second = nextHydrationBatch(cards, first.ids, view, new Set());
  expect(second.more).toBe(false);
  expect(second.ids).toEqual(new Set([...first.ids, "14", "0"]));
  expect(nextHydrationBatch(cards.slice(15), new Set(), view, new Set()).ids.size).toBe(5);
});

it("warms distant cards a few at a time, up to 60 live frames", () => {
  const view = { x: 0, y: 0, w: 100, h: 100 };
  const cards: Card[] = Array.from({ length: 80 }, (_, i) => ({
    id: String(i), kind: "html", title: "", rev: 1, order: i,
    frame: { x: i === 5 ? 10 : 5000, y: 10, w: 10, h: 10, heightMode: "auto" },
  }));
  const first = nextHydrationBatch(cards, new Set(), view, new Set(), 2, true);
  expect([...first.ids]).toEqual(["5", "0"]);
  let batch = first;
  while (batch.more) batch = nextHydrationBatch(cards, batch.ids, view, new Set(), 2, true);
  expect(batch.ids.size).toBe(60);
});

it("keeps live only the Cards in view, the focused one and the last four used, however many Cards the Board has", () => {
  const cards: Card[] = Array.from({ length: 500 }, (_, i) => ({
    id: String(i), kind: i === 1 ? "image" : "html", title: "", rev: 1, order: i,
    frame: { x: i * 100, y: 0, w: 90, h: 90, heightMode: "auto" },
  }));
  const at = (x: number) => ({ x, y: 0, w: 290, h: 100 });
  let live = livePagesInView(cards, new Set(["removed"]), at(0), new Set(["400"]));
  expect([...live]).toEqual(["0", "2", "400"]);
  for (let x = 300; x <= 1500; x += 300) live = livePagesInView(cards, live, at(x), new Set());
  expect([...live]).toEqual(["11", "12", "13", "14", "15", "16", "17"]);
});

it("turns at most four visible Cards live on a zoomed-out Board when their snapshots can't be drawn", () => {
  const cards: Card[] = Array.from({ length: 200 }, (_, i) => ({
    id: String(i), kind: "html", title: "", rev: 1, order: i, frame: { x: i * 100, y: 0, w: 90, h: 90, heightMode: "auto" },
  }));
  const view = { x: 300, y: 0, w: 2_000, h: 100 };
  const all = new Set(cards.map((card) => card.id));
  expect([...livePagesZoomedOut(cards, all, view, new Set(["150"]))]).toEqual(["150", "3", "4", "5", "6"]);
  expect([...livePagesZoomedOut(cards, new Set(["1", "9"]), view, new Set())]).toEqual(["9"]);
});

describe("frontend render isolation invariants", () => {
  it("unchanged memoized cards and marks perform 0 re-renders on live refresh/rebase", async () => {
    vi.stubGlobal("EventSource", undefined);
    let rev = 1;
    const makeBoard = () => ({
      seq: rev,
      cards: Array.from({ length: 15 }, (_, i) => ({
        id: `c-${i}`,
        kind: "html",
        title: `Card ${i}`,
        rev: i === 0 ? rev : 1,
        frame: { x: i * 400, y: 0, w: 360, h: 240, zIndex: i },
      })),
      marks: Array.from({ length: 5 }, (_, i) => ({
        id: `m-${i}`,
        cardId: `c-${i}`,
        status: "open",
        text: `Note ${i}`,
        anchor: { x: i * 400 + 380, y: 12 },
        target: { x: i * 400, y: 0, w: 360, h: 240 },
      })),
      ink: [],
      frames: [],
      links: [],
    });

    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(makeBoard()), { status: 200 }));

    const cardRenders = new Map<string, number>();
    const markRenders = new Map<string, number>();
    const MemoCard = memo(function MemoCard({ card }: { readonly card: Card }) {
      cardRenders.set(card.id, (cardRenders.get(card.id) ?? 0) + 1);
      return createElement("div", { "data-card": card.id });
    });
    const MemoMark = memo(function MemoMark({ mark }: { readonly mark: Mark }) {
      markRenders.set(mark.id, (markRenders.get(mark.id) ?? 0) + 1);
      return createElement("div", { "data-mark": mark.id });
    });

    let stateRef: ReturnType<typeof useBoardState> | null = null;
    function Harness() {
      const state = useBoardState("main", () => undefined);
      stateRef = state;
      return createElement(
        "div",
        null,
        state.board.cards.map((c) => createElement(MemoCard, { key: c.id, card: c })),
        state.board.marks.map((m) => createElement(MemoMark, { key: m.id, mark: m })),
      );
    }

    root = createRoot(document.createElement("div"));
    flushSync(() => root?.render(createElement(Harness)));
    await vi.waitFor(() => expect(stateRef?.loaded).toBe(true));

    cardRenders.clear();
    markRenders.clear();
    rev = 2;
    await stateRef!.refresh();
    await vi.waitFor(() => expect(stateRef?.board.seq).toBe(2));

    expect(cardRenders.get("c-0")).toBe(1);
    let unchangedCardRenders = 0;
    for (let i = 1; i < 15; i++) unchangedCardRenders += cardRenders.get(`c-${i}`) ?? 0;
    expect(unchangedCardRenders).toBe(0);
    expect(markRenders.size).toBe(0);
  });

  it("hovering tooltips triggers 0 re-renders on sibling chrome buttons", () => {
    vi.useFakeTimers();
    const buttonRenders = new Map<string, number>();
    const ChromeBtn = memo(function ChromeBtn({ id, label }: { readonly id: string; readonly label: string }) {
      buttonRenders.set(id, (buttonRenders.get(id) ?? 0) + 1);
      const tip = useTooltipGroup();
      return createElement(
        "span",
        null,
        createElement("button", {
          type: "button",
          "data-btn": id,
          onPointerEnter: () => tip.enter(id, label),
          onPointerLeave: () => tip.leave(id),
        }),
        createElement(TooltipBubble, { id }),
      );
    });

    const host = document.createElement("div");
    root = createRoot(host);
    flushSync(() =>
      root?.render(
        createElement(
          "div",
          null,
          Array.from({ length: 12 }, (_, i) => createElement(ChromeBtn, { key: i, id: `t-${i}`, label: `Tool ${i}` })),
        ),
      ),
    );
    buttonRenders.clear();

    const btn0 = host.querySelector<HTMLButtonElement>('[data-btn="t-0"]')!;
    const btn1 = host.querySelector<HTMLButtonElement>('[data-btn="t-1"]')!;
    flushSync(() => {
      btn0.dispatchEvent(new Event("pointerover", { bubbles: true }));
      btn0.dispatchEvent(new Event("pointerenter", { bubbles: false }));
    });
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    flushSync(() => {
      btn0.dispatchEvent(new Event("pointerout", { bubbles: true }));
      btn1.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    expect(buttonRenders.size).toBe(0);
  });

  it("toggling 1 TraceStepRow re-renders only that row, not its siblings", () => {
    const steps = Array.from({ length: 8 }, (_, i) => ({
      kind: "tool" as const,
      title: `Step ${i}`,
      detail: `Detail ${i}`,
      status: "ok" as const,
    }));
    const rowRenders = new Map<number, number>();
    const TrackedRow = memo(function TrackedRow(props: Parameters<typeof TraceStepRow>[0]) {
      rowRenders.set(props.index, (rowRenders.get(props.index) ?? 0) + 1);
      return createElement(TraceStepRow, props);
    });

    let toggleFn: ((index: number) => void) | null = null;
    function Harness() {
      const [open, toggle] = useOpenRows();
      toggleFn = toggle;
      return createElement(
        "ol",
        null,
        steps.map((step, i) => createElement(TrackedRow, { key: i, index: i, step, open: open.has(i), interactive: true, onToggle: toggle })),
      );
    }

    root = createRoot(document.createElement("div"));
    flushSync(() => root?.render(createElement(Harness)));
    rowRenders.clear();

    flushSync(() => toggleFn?.(3));
    expect(rowRenders.get(3)).toBe(1);
    expect(rowRenders.size).toBe(1);
  });

  it("SelectionToolbar skips re-render and forced layout reads when anchor values and props are unchanged", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const onDelete = vi.fn();
    const shapes = [] as const;
    const gbrSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");

    root = createRoot(host);
    flushSync(() =>
      root?.render(
        createElement(SelectionToolbar, {
          anchor: { x: 100, y: 120, w: 300, h: 200 },
          viewport: { w: 1440, h: 900 },
          cardCount: 1,
          shapes,
          onDelete,
        }),
      ),
    );
    gbrSpy.mockClear();

    flushSync(() =>
      root?.render(
        createElement(SelectionToolbar, {
          anchor: { x: 100, y: 120, w: 300, h: 200 },
          viewport: { w: 1440, h: 900 },
          cardCount: 1,
          shapes,
          onDelete,
        }),
      ),
    );
    expect(gbrSpy).not.toHaveBeenCalled();
    host.remove();
  });

  it("LineageLayer keeps shafts invariant and skips SVG path length measurement on zoom settle", () => {
    const cards: Card[] = [
      { id: "c1", kind: "md", title: "One", rev: 1, order: 0, frame: { x: 0, y: 0, w: 200, h: 120 } },
      { id: "c2", kind: "md", title: "Two", rev: 1, order: 1, frame: { x: 380, y: 40, w: 200, h: 120 } },
      { id: "c3", kind: "md", title: "Three", rev: 1, order: 2, frame: { x: 760, y: 120, w: 200, h: 120 } },
    ];
    const edges: Edge[] = [
      { id: "e-sketchy", from: "c1", to: "c2", style: "sketchy", routing: "curved" },
      { id: "e-dashed", from: "c2", to: "c3", style: "dashed", routing: "elbow" },
      { id: "e-dotted", from: "c1", to: "c3", style: "dotted", routing: "straight" },
      { id: "e-flow", from: "c3", to: "c1", style: "flow", routing: "curved" },
      { id: "e-none", from: "c2", to: "c1", style: "none", routing: "curved" },
    ];

    let lengthCalls = 0;
    const origGetTotalLength = SVGPathElement.prototype.getTotalLength;
    Object.defineProperty(SVGPathElement.prototype, "getTotalLength", {
      configurable: true,
      value() {
        lengthCalls++;
        return 420;
      },
    });

    const host = document.createElement("div");
    root = createRoot(host);
    try {
      flushSync(() => root?.render(createElement(LineageLayer, { cards, edges, z: 1 })));
      expect(lengthCalls).toBe(2);

      const initialShafts = new Map(
        edges.map((e) => [
          e.id,
          host.querySelector(`g[data-edge-id="${e.id}"] path[data-edge-shaft]`)?.getAttribute("d") ?? "",
        ]),
      );

      for (const z of [0.5, 2, 0.35, 1.5]) {
        const beforeRender = lengthCalls;
        flushSync(() => root?.render(createElement(LineageLayer, { cards, edges, z })));
        expect(lengthCalls).toBe(beforeRender);
        for (const e of edges) {
          const from = cards.find((c) => c.id === e.from)!.frame;
          const to = cards.find((c) => c.id === e.to)!.frame;
          const expected = edgePaths(from, to, e, 7 / z);
          const group = host.querySelector(`g[data-edge-id="${e.id}"]`)!;
          const shaftEl = group.querySelector("path[data-edge-shaft]")!;
          const headEl = group.querySelector("path[data-edge-arrow]")!;
          expect(shaftEl.getAttribute("d")).toBe(initialShafts.get(e.id));
          expect(shaftEl.getAttribute("d")).toBe(expected.shaft);
          expect(headEl.getAttribute("d")).toBe(expected.head);
          if (expected.dash !== undefined) {
            expect(shaftEl.getAttribute("stroke-dasharray")).toBe(String(expected.dash));
          } else {
            expect(shaftEl.getAttribute("stroke-dasharray")).toBeNull();
          }
          if (expected.dashOffset !== undefined) {
            expect(shaftEl.getAttribute("stroke-dashoffset")).toBe(String(expected.dashOffset));
          } else {
            expect(shaftEl.getAttribute("stroke-dashoffset")).toBeNull();
          }
        }
      }
    } finally {
      if (origGetTotalLength === undefined) {
        delete (SVGPathElement.prototype as { getTotalLength?: unknown }).getTotalLength;
      } else {
        Object.defineProperty(SVGPathElement.prototype, "getTotalLength", {
          configurable: true,
          value: origGetTotalLength,
        });
      }
    }
  });

  it("SnapOverlay does not subscribe to liveZoom while no snap hits are active", () => {
    const base = createLiveZoom(1);
    let subscribeCalls = 0;
    const trackedZoom = {
      get: base.get,
      set: base.set,
      subscribe(listener: () => void) {
        subscribeCalls++;
        return base.subscribe(listener);
      },
    };
    const host = document.createElement("div");
    root = createRoot(host);
    flushSync(() => root?.render(createElement(SnapOverlay, { hits: [], zoom: trackedZoom })));
    expect(subscribeCalls).toBe(0);
    base.set(2);
    expect(host.innerHTML).toBe("");
  });
});
