// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeskClient } from "../engine/server-sync/deskClient";
import type { Revision } from "../engine/server-sync/cardRevisions";
import { ArtifactCard } from "../primitives/ArtifactCard";
import { canBorrowLiveFrame } from "../primitives/liveCardFrames";
import type { Card } from "../types";
import { DeepDiveModal } from "./DeepDiveModal";

const CARD: Card = {
  id: "hero",
  kind: "html",
  title: "Hero",
  order: 0,
  url: "http://127.0.0.1:4243/s/hero",
  frame: { x: 0, y: 0, w: 480, h: 320 },
  rev: 2,
};

const ORDERED = [{ card: CARD, index: 0, depth: 0, parentId: null, childIds: [] }] as const;

const REVS: Revision[] = [
  { sha: "1111111111111111111111111111111111111111", label: "v1", at: "2026-01-15T10:00:00.000Z" },
  { sha: "2222222222222222222222222222222222222222", label: "v2", at: "2026-01-15T11:00:00.000Z" },
];

const fakeClient = (): DeskClient =>
  ({
    online: true,
    cardHistory: vi.fn(async () => REVS),
    revertCard: vi.fn(async () => true),
  }) as unknown as DeskClient;

const noop = (): undefined => undefined;

const diveProps = (over: Partial<Parameters<typeof DeepDiveModal>[0]> = {}): Parameters<typeof DeepDiveModal>[0] => ({
  card: CARD,
  ordered: ORDERED,
  palette: "night",
  client: fakeClient(),
  onNavigate: noop,
  onClose: noop,
  onStroke: noop,
  onStrokeAnchor: noop,
  onUndoStroke: noop,
  onMark: noop,
  onPrompt: noop,
  onNotify: noop,
  onReverted: noop,
  ...over,
});

function openDive(over: Partial<Parameters<typeof DeepDiveModal>[0]> = {}): { root: Root; el: HTMLElement } {
  const host = mountEl();
  flushSync(() => host.root.render(createElement(DeepDiveModal, diveProps(over))));
  return host;
}

const key = (init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  flushSync(() => target.dispatchEvent(event));
  return event;
};

const pointer = (el: Element, type: string, x: number, y: number): void => {
  flushSync(() => el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })));
};

const drawStroke = (): void => {
  const ink = document.querySelector(".dive-ink");
  if (!ink) throw new Error("no pen surface");
  Object.assign(ink, { setPointerCapture: noop });
  pointer(ink, "pointerdown", 100, 240);
  pointer(ink, "pointermove", 140, 270);
  pointer(ink, "pointermove", 180, 300);
  pointer(ink, "pointerup", 180, 300);
};

const button = (label: string): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);

const revisionPills = (count: number): Promise<HTMLButtonElement[]> =>
  vi.waitFor(() => {
    const pills = [...document.querySelectorAll<HTMLButtonElement>(".rev-pill")];
    expect(pills).toHaveLength(count);
    return pills;
  }, 4_000);

const roots: Array<{ root: Root; el: HTMLElement }> = [];

function mountEl(): { root: Root; el: HTMLElement } {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  return { root, el };
}

const origMoveBefore = (Element.prototype as { moveBefore?: unknown }).moveBefore;

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
  if (origMoveBefore === undefined) {
    delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
  } else {
    (Element.prototype as { moveBefore?: unknown }).moveBefore = origMoveBefore;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const installMoveBefore = () => {
  (Element.prototype as unknown as { moveBefore: (node: Node, before: Node | null) => void }).moveBefore = function (
    this: Element,
    node: Node,
    before: Node | null,
  ) {
    this.insertBefore(node, before);
  };
};

describe("DeepDiveModal", () => {
  it("reloads its own frame when an instance's source changes", () => {
    const { root } = mountEl();
    const card = { ...CARD, id: "copy", component: "main" };
    const frame = (rev: number) => {
      const cards = [card, { ...CARD, id: "main", rev }];
      const ordered = cards.map((item, index) => ({ card: item, index, depth: 0, parentId: null, childIds: [] }));
      flushSync(() => root.render(createElement(DeepDiveModal, diveProps({ card, ordered }))));
      return document.querySelector(".dive-frame-host iframe")!;
    };
    const first = frame(1);
    expect(frame(1)).toBe(first);
    expect(frame(2)).not.toBe(first);
  });

  it("borrows the card's live iframe without mounting a throwaway fallback iframe", async () => {
    installMoveBefore();
    const client = fakeClient();
    const cardHost = mountEl();
    flushSync(() => {
      cardHost.root.render(
        createElement(ArtifactCard, {
          card: CARD,
          rank: 1,
          selected: false,
          engaged: false,
          inspecting: false,
          client,
          onExpand: () => undefined,
          onInspect: () => undefined,
          onPicked: () => undefined,
          onMark: () => undefined,
          onFork: () => undefined,
          onEscape: () => undefined,
          onPrompt: () => undefined,
          onNotify: () => undefined,
          onApplied: () => undefined,
          onContentHeight: () => undefined,
        }),
      );
    });
    const liveFrame = cardHost.el.querySelector("iframe");
    expect(liveFrame).not.toBeNull();
    expect(canBorrowLiveFrame(CARD.id)).toBe(true);
    const posts = vi.fn();
    Object.defineProperty(liveFrame, "contentWindow", { value: { postMessage: posts } });
    // why: Happy DOM fires extra load events when the frame moves between hosts.
    const manualLoad = new Event("load");
    liveFrame!.addEventListener("load", (event) => {
      if (event !== manualLoad) event.stopImmediatePropagation();
    }, true);
    const load = () => liveFrame!.dispatchEvent(manualLoad);
    const boardInput = () => posts.mock.calls.splice(0).map(([msg]) => msg).filter((msg) => msg.type === "desk:board-input").map((msg) => msg.on);
    load();
    expect(boardInput()).toEqual([true]);

    const createdIframes: HTMLIFrameElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      const node = origCreateElement(tag, opts);
      if (tag.toLowerCase() === "iframe") createdIframes.push(node as HTMLIFrameElement);
      return node;
    }) as typeof document.createElement);

    const modalHost = mountEl();
    flushSync(() => {
      modalHost.root.render(
        createElement(DeepDiveModal, {
          card: CARD,
          ordered: ORDERED,
          palette: "night",
          client,
          onNavigate: () => undefined,
          onClose: () => undefined,
          onStroke: () => undefined,
          onStrokeAnchor: () => undefined,
          onUndoStroke: () => undefined,
          onMark: () => undefined,
          onPrompt: () => undefined,
          onNotify: () => undefined,
          onReverted: () => undefined,
        }),
      );
    });
    expect(createdIframes).toHaveLength(0);
    const diveHost = document.querySelector(".dive-frame-host");
    expect(diveHost?.contains(liveFrame)).toBe(true);
    load();
    expect(boardInput()).toEqual([false, false]);

    const revButtons = await revisionPills(2);
    flushSync(() => revButtons[0]?.click());
    expect(createdIframes).toHaveLength(1);
    expect(createdIframes[0]?.src).toContain(`rev=${REVS[0]?.sha}`);
    expect(cardHost.el.contains(liveFrame)).toBe(true);
    expect(boardInput()).toEqual([true]);

    flushSync(() => revButtons[1]?.click());
    expect(createdIframes).toHaveLength(1);
    expect(diveHost?.contains(liveFrame)).toBe(true);
  });

  it("mounts a fallback iframe when moveBefore is unavailable", () => {
    delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    const client = fakeClient();
    const modalHost = mountEl();
    flushSync(() => {
      modalHost.root.render(
        createElement(DeepDiveModal, {
          card: CARD,
          ordered: ORDERED,
          palette: "night",
          client,
          onNavigate: () => undefined,
          onClose: () => undefined,
          onStroke: () => undefined,
          onStrokeAnchor: () => undefined,
          onUndoStroke: () => undefined,
          onMark: () => undefined,
          onPrompt: () => undefined,
          onNotify: () => undefined,
          onReverted: () => undefined,
        }),
      );
    });
    const ownFrame = document.querySelector<HTMLIFrameElement>(".dive-frame-host iframe");
    expect(ownFrame).not.toBeNull();
    expect(ownFrame?.src).toContain("/s/hero");
  });

  it("renders an image card as the picture with its caption and a way to the full asset, not raw JSON", () => {
    const image: Card = {
      ...CARD,
      id: "shot",
      kind: "image",
      title: "Checkout screenshot",
      image: { url: "/a/shot.png", alt: "Checkout page", caption: "Step 2 of checkout" },
    };
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    openDive({ card: image, ordered: [{ ...ORDERED[0], card: image }] });

    const img = document.querySelector<HTMLImageElement>(".dive-image__img");
    expect(img?.getAttribute("src")).toBe("/a/shot.png");
    expect(img?.alt).toBe("Checkout page");
    expect(document.querySelector(".dive-image__caption")?.textContent).toBe("Step 2 of checkout");
    expect(document.querySelector(".dive-artifact")?.getAttribute("data-kind")).toBe("image");
    expect(document.querySelector(".dive iframe")).toBeNull();
    expect(document.querySelector(".dive-stage")?.textContent).not.toContain('"url"');
    expect(document.querySelector(".dive-revs")).toBeNull();

    const openFull = [...document.querySelectorAll<HTMLButtonElement>(".dive-image__open")].find((b) => b.textContent?.includes("Open full image"));
    flushSync(() => openFull?.click());
    expect(open).toHaveBeenCalledWith("/a/shot.png", "_blank", "noopener,noreferrer");
  });

  it("never offers to open an image URL that is not a web or asset URL", () => {
    const image: Card = { ...CARD, id: "shot", kind: "image", image: { url: "javascript:alert(1)", alt: "" } };
    openDive({ card: image, ordered: [{ ...ORDERED[0], card: image }] });
    expect(document.querySelector(".dive-image__img")).not.toBeNull();
    expect(document.querySelector(".dive-image__open")).toBeNull();
  });

  it("keeps a long revision strip in its own scroller beside the tools, which stay outside it", async () => {
    const many: Revision[] = Array.from({ length: 40 }, (_, i) => ({ sha: `${i}`.padStart(40, "a"), label: `v${i + 1}` }));
    const client = { ...fakeClient(), cardHistory: vi.fn(async () => many) } as unknown as DeskClient;
    openDive({ client });
    const pills = await revisionPills(40);

    const strip = document.querySelector(".dive-revs");
    expect(pills.every((pill) => strip?.contains(pill))).toBe(true);
    const tools = document.querySelector(".dive-tools");
    expect(tools?.querySelector("[data-dive-close] button")).not.toBeNull();
    expect(strip?.contains(tools)).toBe(false);
    expect(strip?.querySelector("[data-dive-close]")).toBeNull();
    expect(document.querySelector(".dive-head")?.lastElementChild).toBe(tools);
  });

  it("commits a red-pen stroke to the board as ink pinned to the card's document, and sends the visit's strokes when the card goes away", () => {
    const onStroke = vi.fn();
    const onMark = vi.fn();
    const onUndoStroke = vi.fn();
    const host = openDive({ onStroke, onMark, onUndoStroke });
    flushSync(() => button("Red pen")?.click());

    drawStroke();
    drawStroke();
    expect(onStroke).toHaveBeenCalledTimes(2);
    const first = onStroke.mock.calls[0]?.[0];
    expect(first).toMatchObject({ kind: "stroke", cardId: "hero", sectionAnchor: { selector: "body", fallbackDocX: 100, fallbackDocY: 240 } });
    expect(first.points[0]).toEqual([100, 240, 0.5]);

    flushSync(() => button("Undo stroke")?.click());
    expect(onUndoStroke).toHaveBeenCalledTimes(1);
    expect(onUndoStroke).toHaveBeenCalledWith(onStroke.mock.calls[1]?.[0].id);
    expect(onMark).not.toHaveBeenCalled();

    flushSync(() => host.root.unmount());
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(onMark).toHaveBeenCalledWith("hero", [first.id]);
  });

  it("undoes a stroke on Cmd+Z and leaves the chord alone when there is nothing to undo", () => {
    const onUndoStroke = vi.fn();
    openDive({ onUndoStroke });
    expect(key({ key: "z", metaKey: true }).defaultPrevented).toBe(false);
    flushSync(() => button("Red pen")?.click());
    drawStroke();
    expect(key({ key: "z", metaKey: true }).defaultPrevented).toBe(true);
    expect(onUndoStroke).toHaveBeenCalledTimes(1);
    expect(button("Undo stroke")?.disabled).toBe(true);
  });

  it("offers no pen to a read-only viewer", () => {
    openDive({ client: { ...fakeClient(), readonly: true } as unknown as DeskClient });
    expect(button("Red pen")).toBeNull();
    expect(document.querySelector(".dive-ink")).toBeNull();
  });

  it("steps between cards on Left / Right and the brackets, and never while a field has the keys", () => {
    const next: Card = { ...CARD, id: "pricing", title: "Pricing" };
    const prev: Card = { ...CARD, id: "intro", title: "Intro" };
    const ordered = [prev, CARD, next].map((card, index) => ({ card, index, depth: 0, parentId: null, childIds: [] }));
    const onNavigate = vi.fn();
    openDive({ ordered, onNavigate });

    expect(key({ key: "ArrowRight" }).defaultPrevented).toBe(true);
    key({ key: "]" });
    key({ key: "ArrowLeft" });
    key({ key: "[" });
    expect(onNavigate.mock.calls.map(([id]) => id)).toEqual(["pricing", "pricing", "intro", "intro"]);

    const field = document.createElement("input");
    document.body.appendChild(field);
    expect(key({ key: "ArrowRight" }, field).defaultPrevented).toBe(false);
    key({ key: "[" }, field);
    field.remove();
    expect(onNavigate).toHaveBeenCalledTimes(4);
  });

  it("scrolls the artifact on Up / Down instead of jumping to another card", () => {
    const child: Card = { ...CARD, id: "child", title: "Child" };
    const ordered = [
      { card: CARD, index: 0, depth: 0, parentId: null, childIds: ["child"] },
      { card: child, index: 1, depth: 1, parentId: "hero", childIds: [] },
    ];
    const onNavigate = vi.fn();
    openDive({ ordered, onNavigate });
    const frame = document.querySelector<HTMLIFrameElement>(".dive-frame-host iframe");
    if (!frame) throw new Error("no artifact frame");
    const posted = vi.fn();
    Object.defineProperty(frame, "contentWindow", { value: { postMessage: posted } });

    expect(key({ key: "ArrowDown" }).defaultPrevented).toBe(true);
    key({ key: "ArrowUp" });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(posted.mock.calls.map(([msg]) => msg)).toEqual([
      { type: "desk:scroll", dy: 80 },
      { type: "desk:scroll", dy: -80 },
    ]);

    key({ key: "ArrowDown", altKey: true });
    expect(onNavigate).toHaveBeenCalledWith("child");
  });
});

it("compares the previous and latest sandbox renders, then returns to a single revision", async () => {
  const onStroke = vi.fn();
  openDive({ onStroke });
  const compare = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Compare");
  await vi.waitFor(() => expect(compare()).toBeDefined());
  flushSync(() => compare()!.click());
  const frames = [...document.querySelectorAll<HTMLIFrameElement>(".dive iframe")];
  expect(frames.map((frame) => new URL(frame.src).searchParams.get("rev"))).toEqual([REVS[1]?.sha, REVS[0]?.sha]);
  expect(frames[1]?.style.mixBlendMode).toBe("difference");
  expect(frames[1]?.getAttribute("sandbox")).toBe("allow-scripts");
  flushSync(() => document.querySelectorAll<HTMLButtonElement>(".dive-compare button")[1]!.click());
  expect(frames[1]?.style.clipPath).toContain("50%");
  const slider = document.querySelector<HTMLInputElement>(".dive-compare input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "30");
  slider.dispatchEvent(new Event("input", { bubbles: true }));
  expect(frames[1]?.style.clipPath).toContain("70%");
  expect(document.querySelector<HTMLElement>(".dive-divider")?.style.transform).toBe("translateX(30%)");
  flushSync(() => button("Red pen")!.click());
  drawStroke();
  expect(onStroke).toHaveBeenCalledWith(expect.objectContaining({ kind: "stroke", cardId: CARD.id }));
  flushSync(() => document.querySelector<HTMLButtonElement>(".dive-head [aria-pressed=true].dive-revert")!.click());
  expect(document.querySelectorAll(".dive iframe")).toHaveLength(1);
});

it("keeps one artifact iframe through header controls, closes the card menu before the modal, and steps back through visited cards", () => {
  const next: Card = { ...CARD, id: "pricing", title: "Pricing" };
  const ordered = [CARD, next].map((card, index) => ({ card, index, depth: 0, parentId: null, childIds: [] }));
  const onNavigate = vi.fn();
  const onClose = vi.fn();
  const host = openDive({ ordered, onNavigate, onClose });
  const frame = document.querySelector(".dive-frame-host iframe");
  expect(frame).not.toBeNull();
  expect(document.querySelector(".dive-title-btn__count")?.textContent).toBe("1/2");
  expect(button("Previous card")?.disabled).toBe(true);

  flushSync(() => button("Mobile viewport")?.click());
  expect(document.querySelector(".dive-panel")?.getAttribute("data-viewport")).toBe("mobile");
  flushSync(() => button("Red pen")?.click());
  expect(document.querySelector(".dive-ink")?.hasAttribute("data-pen")).toBe(true);
  expect(button("Undo stroke")?.disabled).toBe(true);
  flushSync(() => document.querySelector<HTMLButtonElement>(".dive-title-btn")?.click());
  expect(document.querySelector(".dive-title-btn")?.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".dive-frame-host iframe")).toBe(frame);

  key({ key: "Escape" });
  expect(document.querySelector(".dive-title-btn")?.getAttribute("aria-expanded")).toBe("false");
  expect(onClose).not.toHaveBeenCalled();

  flushSync(() => button("Next card")?.click());
  expect(onNavigate).toHaveBeenLastCalledWith("pricing");
  flushSync(() => host.root.render(createElement(DeepDiveModal, diveProps({ card: next, ordered, onNavigate, onClose }))));
  expect(document.querySelector(".dive-title-btn__count")?.textContent).toBe("2/2");
  expect(button("Back to previous card")).not.toBeNull();
  expect(key({ key: "ArrowLeft", altKey: true }).defaultPrevented).toBe(true);
  expect(onNavigate).toHaveBeenLastCalledWith("hero");
  expect(button("Back to previous card")).toBeNull();
});

it("reverts to a picked older revision after confirmation and reports the outcome", async () => {
  const onNotify = vi.fn();
  const reverted = Promise.withResolvers<void>();
  const onReverted = vi.fn(() => reverted.resolve());
  const client = fakeClient();
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  openDive({ client, onNotify, onReverted, ordered: ORDERED });
  await vi.waitFor(() => expect(document.querySelectorAll(".rev-pill")).toHaveLength(2));
  expect(document.querySelector("h2.dive-title")?.textContent).toBe("Hero");
  const revert = () => [...document.querySelectorAll<HTMLButtonElement>(".dive-revert")].find((b) => b.textContent === "Revert to this version");
  expect(revert()).toBeUndefined();
  flushSync(() => document.querySelector<HTMLButtonElement>(".rev-pill")?.click());
  expect(document.querySelector(".rev-pill")?.getAttribute("aria-pressed")).toBe("true");
  flushSync(() => revert()?.click());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(revert()?.disabled).toBe(true);
  await reverted.promise;
  expect(onReverted).toHaveBeenCalledTimes(1);
  expect(client.revertCard).toHaveBeenCalledWith("hero", REVS[0]?.sha);
  expect(onNotify).toHaveBeenCalledWith("Reverted Hero to v1");
  await vi.waitFor(() => expect(revert()?.disabled).toBe(false));
});
