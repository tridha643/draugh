// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it } from "vitest";
import { ZOOM_FAR } from "../hooks/screenScale";
import { NotesLayer } from "./NotesLayer";

type Props = Parameters<typeof NotesLayer>[0];

function layerAt(z: number): HTMLElement {
  const host = document.createElement("div");
  const root = createRoot(host);
  const props = {
    state: { board: { marks: [] }, readonly: false, sentTexts: new Map() },
    selection: { selectedNotes: new Set(), focusMark: null },
    notes: {},
    gestures: {},
    targets: new Map(),
    textDraft: null,
    z,
  } as unknown as Props;
  flushSync(() => root.render(createElement(NotesLayer, props)));
  const layer = host.querySelector<HTMLElement>(".notes-layer");
  root.unmount();
  if (!layer) throw new Error("no notes layer");
  return layer;
}

it("flags a zoomed-out notes layer so touch screens can hide tiny note buttons", () => {
  expect(layerAt(ZOOM_FAR / 2).hasAttribute("data-zoom-far")).toBe(true);
  expect(layerAt(ZOOM_FAR).hasAttribute("data-zoom-far")).toBe(false);
});
