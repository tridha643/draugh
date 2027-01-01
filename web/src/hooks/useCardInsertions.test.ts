// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Card } from "../types";
import { propsDrafts } from "../primitives/liveCardFrames";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { useCardInsertions } from "./useCardInsertions";

const source: Card = { id: "a", title: "A", rev: 2, order: 0, kind: "html", frame: { x: 0, y: 0, w: 380, h: 245 } };
const fork: Card = { ...source, id: "b", frame: { ...source.frame, x: 500 } };
const draft = { rev: 2, declaration: "{}", values: { fare: true } };

async function forkCard(viewWidth: number) {
  const forkCard = vi.fn(async () => fork);
  const glideToBounds = vi.fn();
  const selected = Promise.withResolvers<void>();
  const setSelection = vi.fn(() => selected.resolve());
  const root = createRoot(document.createElement("div"));
  let onFork: (id: string) => void = () => undefined;
  function Harness() {
    ({ onFork } = useCardInsertions({
      stateRef: { current: { client: { forkCard }, present: () => ({ cards: [source] }), refresh: async () => undefined } },
      worldRef: { current: null },
      selectionState: { setSelection },
      cameraController: { viewportWorld: () => ({ x: 0, y: 0, w: viewWidth, h: 600 }), glideToBounds, viewport: { w: viewWidth, h: 600 } },
    } as unknown as CardInsertionOptions));
    return null;
  }
  flushSync(() => root.render(createElement(Harness)));
  onFork("a");
  await selected.promise;
  expect(setSelection).toHaveBeenCalledWith(new Set(["b"]));
  flushSync(() => root.unmount());
  return { forkCard, glideToBounds };
}

it("forks the values being tried, but not ones left over from an older revision", async () => {
  propsDrafts.set("a", draft);
  expect((await forkCard(1000)).forkCard).toHaveBeenCalledWith("a", draft);
  propsDrafts.set("a", { ...draft, rev: 1 });
  expect((await forkCard(1000)).forkCard).toHaveBeenCalledWith("a", undefined);
  propsDrafts.clear();
});

it("moves the camera to both Cards only when the pair, the panel and the note do not fit the view", async () => {
  expect((await forkCard(1000)).glideToBounds).not.toHaveBeenCalled();
  expect((await forkCard(700)).glideToBounds).toHaveBeenCalledWith({ x: 0, y: 0, w: 880, h: 245 }, undefined, expect.any(Number));
  propsDrafts.set("a", draft);
  expect((await forkCard(1000)).glideToBounds).toHaveBeenCalledWith({ x: 0, y: -120, w: 1120, h: 485 }, undefined, expect.any(Number));
  propsDrafts.clear();
});
