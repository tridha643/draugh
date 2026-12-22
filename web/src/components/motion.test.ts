// @vitest-environment happy-dom
import { createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useSwipeDismiss } from "./motion";

const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  flushSync(() => root.unmount());
  vi.unstubAllGlobals();
});

function mountDrawer(side: "left" | "right") {
  const onDismiss = vi.fn();
  function Drawer() {
    const ref = useRef<HTMLElement>(null);
    return createElement("aside", { ref, ...useSwipeDismiss(ref, onDismiss, side) });
  }
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: !query.includes("reduced-motion") }));
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(Drawer)));
  const el = host.querySelector("aside")!;
  Object.defineProperty(el, "offsetWidth", { value: 300 });
  Object.assign(el, { hasPointerCapture: () => true });
  const swipe = (dx: number, dy = 0, end = "pointerup") => {
    const send = (type: string, share: number) =>
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", clientX: 150 + dx * share, clientY: 300 + dy * share }));
    send("pointerdown", 0);
    for (const share of [0.25, 0.5, 0.75, 1]) send("pointermove", share);
    send(end, 1);
  };
  return { el, onDismiss, swipe };
}

it.each([
  ["left", -1],
  ["right", 1],
] as const)("closes a %s drawer only when it is swiped toward its own edge", (side, outward) => {
  const { onDismiss, swipe } = mountDrawer(side);
  swipe(-outward * 200);
  swipe(outward * 40, 200);
  expect(onDismiss).not.toHaveBeenCalled();
  swipe(outward * 200);
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("finishes springing back when a tap lands on the drawer halfway", async () => {
  const { el, swipe } = mountDrawer("right");
  swipe(60, 0, "pointercancel");
  expect(el.style.transform).not.toBe("");
  swipe(0);
  await vi.waitFor(() => expect(el.style.transform).toBe(""), { timeout: 3000 });
  expect(el.dataset.swiping).toBeUndefined();
});
