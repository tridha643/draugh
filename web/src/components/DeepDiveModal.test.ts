// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeskClient, Revision } from "../engine/boardSync";
import { ArtifactCard, canBorrowLiveFrame } from "../primitives/ArtifactCard";
import type { Card } from "../types";
import { DeepDiveModal } from "./DeepDiveModal";

const CARD: Card = {
  id: "hero",
  kind: "html",
  title: "Hero",
  order: "a0",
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
  it("borrows the card's live iframe without mounting a throwaway fallback iframe", async () => {
    const happyWindow = window as unknown as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } };
    if (happyWindow.happyDOM?.settings) happyWindow.happyDOM.settings.disableIframePageLoading = true;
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
          onFork: () => undefined,
          onEscape: () => undefined,
          onPrompt: () => undefined,
          onNotify: () => undefined,
          onContentHeight: () => undefined,
        }),
      );
    });
    const liveFrame = cardHost.el.querySelector("iframe");
    expect(liveFrame).not.toBeNull();
    expect(canBorrowLiveFrame(CARD.id)).toBe(true);

    // Track every <iframe> created while DeepDiveModal mounts and switches revisions.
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
          onMark: () => undefined,
          onPrompt: () => undefined,
          onNotify: () => undefined,
          onReverted: () => undefined,
        }),
      );
    });
    // Zero throwaway iframes mounted on open; the live iframe was borrowed directly into .dive-frame-host.
    expect(createdIframes).toHaveLength(0);
    const diveHost = document.querySelector(".dive-frame-host");
    expect(diveHost?.contains(liveFrame)).toBe(true);

    // Wait for revisions to populate, then pick v1 -> mounts 1 revision iframe and restores the live iframe.
    await new Promise((r) => setTimeout(r, 20));
    const revButtons = [...document.querySelectorAll<HTMLButtonElement>(".rev-pill")];
    expect(revButtons).toHaveLength(2);
    flushSync(() => revButtons[0]?.click());
    expect(createdIframes).toHaveLength(1);
    expect(createdIframes[0]?.src).toContain(`rev=${REVS[0]?.sha}`);
    expect(cardHost.el.contains(liveFrame)).toBe(true);

    // Switch back to latest (v2) -> borrows live iframe again with zero extra iframes created.
    flushSync(() => revButtons[1]?.click());
    expect(createdIframes).toHaveLength(1);
    expect(diveHost?.contains(liveFrame)).toBe(true);
  });

  it("mounts a fallback iframe when moveBefore is unavailable", () => {
    const happyWindow = window as unknown as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } };
    if (happyWindow.happyDOM?.settings) happyWindow.happyDOM.settings.disableIframePageLoading = true;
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
});
