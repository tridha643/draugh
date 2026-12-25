import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TOOL_SPECS } from "../engine/dockTools";
import type { Tool } from "../types";
import { DockToolButton } from "./DockButtons";

const nameOf = (tool: Tool): string | undefined => {
  const spec = TOOL_SPECS.find((candidate) => candidate.tool === tool)!;
  const tip = { enter: () => undefined, leave: () => undefined, dismiss: () => undefined };
  const html = renderToStaticMarkup(createElement(DockToolButton, { spec, tip, active: false, locked: false, instant: false, onTool: () => undefined }));
  return /aria-label="([^"]*)"/.exec(html)?.[1];
};

it("names a tool with its shortcut, or alone when it has none", () => {
  expect([nameOf("lasso"), nameOf("pen")]).toEqual(["Lasso", "Pen (P)"]);
});
