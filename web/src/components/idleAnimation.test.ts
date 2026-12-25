// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Card } from "../types";
import { AgentWorkingLayer } from "./AgentWorking";
import { MorphIcon } from "../primitives/icons";
import { StatusBadge } from "./StatusBadge";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  const style = document.createElement("style");
  style.textContent = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");
  document.head.replaceChildren(style);
  host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("spins the spinner only while its icon shows", () => {
  const spinner = (name: "send" | "spinner"): string => {
    flushSync(() => root.render(createElement(MorphIcon, { name, names: ["send", "spinner"] })));
    const element = host.querySelector(".icon-morph__spinner");
    if (!element) throw new Error("no spinner");
    return getComputedStyle(element).animation;
  };
  expect(spinner("send")).toBe("none");
  expect(spinner("spinner")).toContain("send-spin");
});

it.each(["connecting", "reconnecting"] as const)("holds the %s dot still under reduced motion", (status) => {
  const { device } = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings;
  const dotAnimation = (motion: "reduce" | "no-preference"): string => {
    device.prefersReducedMotion = motion;
    flushSync(() => root.render(createElement(StatusBadge, { key: motion, status })));
    return getComputedStyle(host.querySelector(".status-dot")!).animation;
  };
  expect([dotAnimation("reduce"), dotAnimation("no-preference")]).toEqual(["none", expect.stringContaining("pulse")]);
});

it.each([false, true])("pauses a working Card's dither only while it is outside the view (Safari: %s)", (safari) => {
  let report: (entries: readonly { readonly isIntersecting: boolean }[]) => void = () => undefined;
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    readonly observe = vi.fn();
    readonly disconnect = disconnect;
    constructor(callback: typeof report) {
      report = callback;
    }
  });
  host.className = "world";
  host.toggleAttribute("data-safari", safari);
  const card: Card = { id: "a", kind: "html", title: "A", rev: 1, order: 0, frame: { x: 0, y: 0, w: 400, h: 300 } };
  flushSync(() =>
    root.render(createElement(AgentWorkingLayer, { cards: [card], states: new Map([["a", "working" as const]]), ranks: new Map() })),
  );
  const layer = host.querySelector<HTMLElement>("[data-agent-working=a]")!;
  const dot = host.querySelector<HTMLElement>(".agent-working__dot")!;
  const dither = host.querySelector<HTMLElement>(".agent-working__dither")!;
  const playState = (element: HTMLElement): string => getComputedStyle(element).getPropertyValue("animation-play-state");
  expect(getComputedStyle(dither).animation).toContain("agent-working-dither");
  expect(playState(dither)).not.toBe("paused");

  flushSync(() => report([{ isIntersecting: true }, { isIntersecting: false }]));
  expect([layer, dot, dither].map(playState)).toEqual(["paused", "paused", "paused"]);

  flushSync(() => report([{ isIntersecting: true }]));
  expect(layer.hasAttribute("data-offscreen")).toBe(false);
  expect(playState(dither)).not.toBe("paused");

  flushSync(() => root.render(null));
  expect(disconnect).toHaveBeenCalledOnce();
});
