// @vitest-environment happy-dom
import { createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastStore } from "../engine/toasts";
import { Toaster } from "./Toaster";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
  vi.useRealTimers();
});

function mount(store: ToastStore, strict = false): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  const toaster = createElement(Toaster, { store });
  flushSync(() => root.render(strict ? createElement(StrictMode, null, toaster) : toaster));
  return el;
}

const live = (el: HTMLElement): string[] => [...el.querySelectorAll(".toast:not([data-leaving]) .toast__text")].map((t) => t.textContent ?? "");

describe("Toaster", () => {
  it("keeps a queued toast counting down through Strict Mode effect replay", () => {
    vi.useFakeTimers();
    const store = new ToastStore(() => Date.now());
    const expire = vi.fn();
    store.show({ text: "Saved", ms: 1000, onExpire: expire });
    const el = mount(store, true);
    expect(live(el)).toEqual(["Saved"]);
    flushSync(() => vi.advanceTimersByTime(1000));
    expect(expire).toHaveBeenCalledTimes(1);
    expect(live(el)).toEqual([]);
  });

  it("stacks a status toast under an Undo toast instead of replacing it", () => {
    const store = new ToastStore(() => 0);
    const el = mount(store);
    const undone: string[] = [];
    flushSync(() => {
      store.show({ text: "Deleted 1 card", ms: 5000, action: { label: "Undo", run: () => undone.push("card") } });
      store.show({ text: "Tool lock on" });
    });
    expect(live(el)).toEqual(["Deleted 1 card", "Tool lock on"]);
    expect([...el.querySelectorAll<HTMLElement>(".toast")].map((t) => t.style.getPropertyValue("--row"))).toEqual(["0", "1"]);

    flushSync(() => el.querySelector<HTMLButtonElement>(".toast__action")?.click());
    expect(undone).toEqual(["card"]);
    expect(live(el)).toEqual(["Tool lock on"]);
  });

  it("holds every countdown while the pointer rests on the stack", () => {
    let clock = 0;
    const store = new ToastStore(() => clock);
    const el = mount(store);
    const expired: string[] = [];
    flushSync(() => void store.show({ text: "Deleted 1 card", ms: 5000, action: { label: "Undo", run: () => undefined }, onExpire: () => expired.push("card") }));
    const stack = el.querySelector<HTMLElement>(".toaster");
    flushSync(() => stack?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    clock = 60_000;
    flushSync(() => store.dismiss(-1));
    expect(live(el)).toEqual(["Deleted 1 card"]);
    expect(expired).toEqual([]);

    flushSync(() => stack?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body })));
    clock += 5000;
    flushSync(() => store.dismiss(-1));
    expect(live(el)).toEqual([]);
    expect(expired).toEqual(["card"]);
  });
});
