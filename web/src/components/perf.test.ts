// @vitest-environment happy-dom
import { createElement, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Card, Mark } from "../types";
import { nextHydrationBatch } from "../hooks/canvasHelpers";
import { useBoardState } from "../useBoardState";
import { TraceStepRow, useOpenRows } from "../primitives/TraceCard";
import { SelectionToolbar } from "./SelectionToolbar";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";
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

    // Reset counts after initial load, then bump only c-0 on server and refresh.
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

    // Re-render parent with freshly allocated equivalent anchor + viewport objects: 0 forced layout reads.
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
});
