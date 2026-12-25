// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Tool } from "../types";
import { CollapsibleDock } from "./CollapsibleDock";
import "./PhoneTools";

const MORE = "[data-overflow-toggle] button";
let root: Root;
let host: HTMLElement;
const actions: string[] = [];

function Dock() {
  const [tool, onTool] = useState<Tool>("select");
  const [locked, setLocked] = useState(false);
  const [menuOpen, onMenuOpenChange] = useState(false);
  return createElement(CollapsibleDock, { tool, onTool, locked, onToggleLock: () => setLocked(!locked), onAction: (action) => void actions.push(action), menuOpen, onMenuOpenChange });
}

const find = (selector: string): HTMLElement => {
  const found = host.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
const click = (selector: string) => act(async () => find(selector).click());
const active = () => host.querySelector(".dock [data-active]")?.closest<HTMLElement>("[data-dock-tool]")?.dataset.dockTool;
const send = (selector: string, type: string, x: number, y: number, init: PointerEventInit = {}) =>
  act(async () => void find(selector).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, ...init })));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("hover: none") }));
  actions.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(Dock)));
  await vi.waitFor(() => act(async () => void find(MORE)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("arms a shape on the first tap and opens every tool on the second", async () => {
  await click('.dock [data-dock-tool="rect"] button');
  expect(active()).toBe("rect");
  expect(host.querySelector(".tool-tray")).toBeNull();
  await click('.dock [data-dock-tool="rect"] button');
  expect(host.querySelector(".tool-tray")).not.toBeNull();
});

it("picks from the tray, closes it and shows the armed tool on the All tools button", async () => {
  await click(MORE);
  await click('.tray-cell[data-action="highlighter"]');
  expect(host.querySelector(".tool-tray")).toBeNull();
  expect(find("[data-overflow-toggle]").dataset.dockTool).toBe("highlighter");
  expect(find(MORE).getAttribute("aria-label")).toBe("Highlighter active, all tools");
  await click(MORE);
  await click('.tray-cell[data-action="oval"]');
  expect(active()).toBe("oval");
  await click(MORE);
  await click('.tray-cell[data-action="mermaid"]');
  expect(actions).toEqual(["mermaid"]);
});

it("switches tools with a slide and does not also open the tray", async () => {
  await send(MORE, "pointerdown", 0, 0);
  await send(MORE, "pointermove", 0, -90);
  expect(find(".tool-flick").dataset.aimed).toBe("text");
  await send(MORE, "pointermove", -64, -64);
  await send(MORE, "pointerup", -64, -64);
  await click(MORE);
  expect(host.querySelector(".tool-flick, .tool-tray")).toBeNull();
  expect(active()).toBe("erase");
  await send(MORE, "pointerdown", 0, 0);
  await send(MORE, "pointerup", 0, 0);
  await click(MORE);
  expect(host.querySelector(".tool-tray")).not.toBeNull();
});

it("changes nothing when the slide is cancelled, ends nowhere or comes from another finger", async () => {
  await send(MORE, "pointerdown", 0, 0);
  await send(MORE, "pointermove", -64, -64);
  await send(MORE, "pointerup", 0, -90, { pointerId: 2 });
  await send(MORE, "pointercancel", -64, -64);
  expect(host.querySelector(".tool-flick")).toBeNull();
  await send(MORE, "pointerdown", 0, 0);
  await send(MORE, "pointermove", 0, -400);
  await send(MORE, "pointerup", 0, -400);
  await send(MORE, "pointerdown", 0, 0, { pointerType: "mouse" });
  await send(MORE, "pointermove", -64, -64);
  expect(host.querySelector(".tool-flick")).toBeNull();
  expect(active()).toBe("select");
});

it("pins tools from Edit toolbar and keeps the grouped shapes fixed", async () => {
  await click(MORE);
  await click("[data-edit-toolbar]");
  await click('[data-pin-tool="laser"]');
  expect(find('[data-pin-tool="oval"]').matches(":disabled")).toBe(true);
  expect(host.querySelector('.dock [data-dock-tool="laser"]')).not.toBeNull();
  await click("[data-reset-toolbar]");
  expect(host.querySelector('.dock [data-dock-tool="laser"]')).toBeNull();
});

it("keeps a shape from More shapes on the Shape button, and hides the picker while pins are edited", async () => {
  await click(MORE);
  const star = find('.tray-group[aria-label="More shapes"] [data-action="star"]');
  expect(star.getAttribute("aria-label")).toBe("Star");
  await click('[data-action="star"]');
  expect(host.querySelector(".tool-tray")).toBeNull();
  expect(active()).toBe("star");
  expect(find('[data-dock-tool="star"] button').getAttribute("aria-label")).toBe("Star");
  await click('[data-dock-tool="pen"] button');
  expect(host.querySelector('.dock [data-dock-tool="star"]')).not.toBeNull();
  await click(MORE);
  await click("[data-edit-toolbar]");
  expect(host.querySelector('[data-action="star"], [data-pin-tool="star"]')).toBeNull();
});
