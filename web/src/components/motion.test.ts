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
  const send = (type: string, dx: number, dy = 0, pointerId = 1) =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, pointerType: "touch", clientX: 150 + dx, clientY: 300 + dy }));
  const swipe = (dx: number, dy = 0, end = "pointerup") => {
    send("pointerdown", 0);
    for (const share of [0.25, 0.5, 0.75, 1]) send("pointermove", dx * share, dy * share);
    send(end, dx, dy);
  };
  return { el, onDismiss, swipe, send };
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

it("springs back when a second finger lands during a swipe", async () => {
  const { el, send } = mountDrawer("right");
  send("pointerdown", 0);
  send("pointermove", 60);
  send("pointerdown", 0, 0, 2);
  send("pointerup", 0, 0, 2);
  send("pointercancel", 60);
  await vi.waitFor(() => expect(el.style.transform).toBe(""), { timeout: 3000 });
  expect(el.dataset.swiping).toBeUndefined();
});

it("carries on from where it is when grabbed again before it starts springing back", () => {
  const { el, swipe, send } = mountDrawer("right");
  swipe(60, 0, "pointercancel");
  send("pointerdown", 0);
  send("pointermove", 10);
  expect(el.style.transform).toBe("translate3d(70px, 0, 0)");
});
