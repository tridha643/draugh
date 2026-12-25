// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { ToastStore } from "../engine/toasts";
import { saveCamera } from "../engine/savedCamera";

let root: Root;
const toasts = new ToastStore();
afterEach(() => {
  flushSync(() => root?.unmount());
  toasts.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("pins a distant frame, highlights a captured drag, and moves without panning until undo", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("EventSource", undefined);
  vi.stubGlobal("fetch", async () =>
    Response.json({
      cards: [
        { id: "a", title: "A", kind: "md", rev: 1, frame: { x: 10, y: 20, w: 300, h: 200 } },
        { id: "b", title: "B", kind: "md", rev: 1, frame: { x: 340, y: 20, w: 160, h: 200 } },
      ],
      frames: [{ id: "archive", name: "Archive", x: 8000, y: 1000, w: 520, h: 420 }],
      seq: 1,
    }),
  );
  saveCamera({ x: 45, y: 20, z: 1.5 }, "main");
  const host = document.createElement("div");
  root = createRoot(host);
  flushSync(() => root.render(createElement(App, { boardId: "main", toasts })));
  await vi.waitFor(() => expect(host.querySelector(".frame-shortcut select")).toBeTruthy());
  const select = host.querySelector<HTMLSelectElement>(".frame-shortcut select")!;
  const choose = (id: string) => {
    select.value = id;
    flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
  };
  choose("archive");
  expect(storage.get("draugh:frame-shortcut:main")).toBe("archive");
  const target = host.querySelector<HTMLElement>("[data-frame-shortcut]")!;
  expect(target.textContent).toContain("Drop here");
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(700, 60, 120, 50));
  const canvas = host.querySelector<HTMLElement>(".canvas")!;
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => false;
  await vi.waitFor(() => expect(host.querySelectorAll(".card[data-card-id]")).toHaveLength(2));
  const second = host.querySelector<HTMLElement>('.card[data-card-id="b"]')!;
  const card = host.querySelector<HTMLElement>('.card[data-card-id="a"]')!;
  const world = host.querySelector<HTMLElement>(".world")!;
  const before = card.style.transform;
  const camera = world.style.transform;
  const pointer = (el: Element, type: string, x: number, shiftKey = false) =>
    flushSync(() =>
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, shiftKey, clientX: x, clientY: 80 })),
    );
  const secondBefore = second.style.transform;
  pointer(second, "pointerdown", 610);
  pointer(canvas, "pointermove", 740);
  expect(target.dataset.over).toBe("true");
  pointer(canvas, "pointercancel", 740);
  expect(target.dataset.over).toBeUndefined();
  expect(second.style.transform).toBe(secondBefore);

  pointer(card, "pointerdown", 120, true);
  pointer(canvas, "pointermove", 740);
  expect(target.dataset.over).toBe("true");
  pointer(canvas, "pointerup", 740);
  expect(target.dataset.over).toBeUndefined();
  expect(card.style.transform).toContain("8024px");
  expect(second.style.transform).toContain("8354px");
  expect(toasts.snapshot().at(-1)?.text).toBe("Moved to Archive");
  expect(world.style.transform).toBe(camera);
  flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true })));
  expect(card.style.transform).toBe(before);
  expect(second.style.transform).toBe(secondBefore);
  choose("");
  expect(storage.has("draugh:frame-shortcut:main")).toBe(false);
  expect(host.querySelector("[data-frame-shortcut]")).toBeNull();
});
