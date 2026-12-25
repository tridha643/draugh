// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { InkShape } from "../types";
import { InkText, paintText, textLayout } from "./InkText";

const shape = { id: "s", seed: 1, x1: 0, y1: 0, x2: 0, y2: 200, label: "Go" };

it.each<[InkShape["kind"], boolean]>([
  ["arrow", true],
  ["line", true],
  ["rect", false],
])("marks a label on %s as on a line: %s, both when drawn and while it moves", (kind, onLine) => {
  const layout = textLayout({ ...shape, kind } as Parameters<typeof textLayout>[0])!;
  expect(renderToStaticMarkup(createElement(InkText, { layout })).includes("data-on-line")).toBe(onLine);
  const el = document.createElementNS("http://www.w3.org/2000/svg", "text") as SVGTextElement;
  paintText(el, layout);
  expect(el.hasAttribute("data-on-line")).toBe(onLine);
  paintText(el, { ...layout, onLine: false });
  expect(el.hasAttribute("data-on-line")).toBe(false);
});
