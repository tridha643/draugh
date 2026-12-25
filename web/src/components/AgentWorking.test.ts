// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AgentWorkingLayer } from "./AgentWorking";

afterEach(() => vi.unstubAllGlobals());

it("dithers a working Card without a canvas, which in Safari would make the whole Board a full-size layer", () => {
  const host = document.createElement("div");
  const card = { id: "a", kind: "html", title: "", rev: 1, order: 0, frame: { x: 0, y: 0, w: 90, h: 90, heightMode: "auto" } } as const;
  const render = () => {
    const root = createRoot(host);
    flushSync(() => root.render(createElement(AgentWorkingLayer, {
      cards: [card], states: new Map([["a", "working" as const]]), ranks: new Map(),
    })));
    const seen = [host.querySelectorAll(".agent-working__dither").length, host.querySelectorAll("canvas").length, host.textContent];
    flushSync(() => root.unmount());
    return seen;
  };
  expect(render()).toEqual([1, 0, "Working"]);
  vi.stubGlobal("GestureEvent", class {});
  expect(render()).toEqual([1, 0, "Working"]);
});

it("names who reserved a Card or Frame and who is next, and lets only an editor release it", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const frame = { x: 0, y: 0, w: 90, h: 90 };
  const cards = ["a", "b"].map((id) => ({ id, kind: "html", title: "", rev: 1, order: 0, frame }) as const);
  const until = { since: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-01T00:10:00.000Z" };
  const end = new Date(until.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const reservations = [
    { target: { kind: "card", id: "a" }, instance: "codex@vps-1", note: "copy", wantedBy: "claude@mac", ...until },
    { target: { kind: "frame", id: "b" }, instance: "claude@mac", ...until },
  ] as const;
  const onRelease = vi.fn();
  const render = (release?: typeof onRelease) =>
    flushSync(() => root.render(createElement(AgentWorkingLayer, {
      cards, frames: [{ id: "b", name: "Flow", ...frame }], states: new Map([["a", "working" as const]]), ranks: new Map(), reservations, onRelease: release,
    })));
  const labels = () => [...host.querySelectorAll(".agent-working__text")].map((text) => text.textContent);

  render();
  expect(labels()).toEqual([`Working · codex@vps-1 · until ${end} · claude@mac is next · copy`, `claude@mac · until ${end}`]);
  expect(host.querySelectorAll("button")).toHaveLength(0);
  expect(host.querySelectorAll('[data-agent-state="reserved"] > .agent-working__pill:only-child')).toHaveLength(1);

  render(onRelease);
  host.querySelector<HTMLButtonElement>("[aria-label=\"Release claude@mac's reservation\"]")?.click();
  expect(onRelease.mock.calls).toEqual([[reservations[1]]]);
  flushSync(() => root.unmount());
});
