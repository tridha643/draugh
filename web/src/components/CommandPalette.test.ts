// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { Command } from "../engine/commands";
import { CommandPalette } from "./CommandPalette";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

interface Mounted {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  /** What happened, in order: a command id when one ran, "close" when the switcher asked to close. */
  readonly log: string[];
}

function mount(): Mounted {
  const log: string[] = [];
  const command = (id: string, group: Command["group"], title: string): Command => ({ id, group, title, run: () => log.push(id) });
  const commands = [command("action:fit", "Actions", "Zoom to fit"), command("card:c1", "Cards", "Retry flow"), command("card:c2", "Cards", "Billing"), command("board:spec", "Boards", "Auth spec")];
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  flushSync(() => root.render(createElement(CommandPalette, { commands, onClose: () => log.push("close") })));
  const input = el.querySelector<HTMLInputElement>(".cmdk__input");
  if (!input) throw new Error("switcher did not render its field");
  return { el, input, log };
}

function type(input: HTMLInputElement, text: string): void {
  // React tracks the value it last wrote, so the DOM value is set through the native setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  flushSync(() => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(input: HTMLInputElement, key: string, init: KeyboardEventInit = {}): void {
  flushSync(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

const rows = (el: HTMLElement): string[] => [...el.querySelectorAll<HTMLElement>(".cmdk__item")].map((r) => r.dataset.command ?? "");
const selected = (el: HTMLElement): string | undefined => el.querySelector<HTMLElement>('.cmdk__item[aria-selected="true"]')?.dataset.command;

describe("CommandPalette", () => {
  it("opens focused on its field with everything listed under group headings", () => {
    const m = mount();
    expect(document.activeElement).toBe(m.input);
    expect(rows(m.el)).toEqual(["action:fit", "card:c1", "card:c2", "board:spec"]);
    expect([...m.el.querySelectorAll(".cmdk__group")].map((g) => g.textContent)).toEqual(["Actions", "Cards", "Boards"]);
  });

  it("narrows to what the query matches and runs the best match on Enter", () => {
    const m = mount();
    type(m.input, "retr");
    expect(rows(m.el)).toEqual(["card:c1"]);
    press(m.input, "Enter");
    expect(m.log).toEqual(["close", "card:c1"]);
  });

  it("moves the selection with the arrow keys, wrapping at the ends", () => {
    const m = mount();
    expect(selected(m.el)).toBe("action:fit");
    press(m.input, "ArrowDown");
    expect(selected(m.el)).toBe("card:c1");
    press(m.input, "ArrowUp");
    press(m.input, "ArrowUp");
    expect(selected(m.el)).toBe("board:spec");
    press(m.input, "Enter");
    expect(m.log).toEqual(["close", "board:spec"]);
  });

  it("runs the row that is clicked", () => {
    const m = mount();
    flushSync(() => m.el.querySelector<HTMLElement>('[data-command="card:c2"]')?.click());
    expect(m.log).toEqual(["close", "card:c2"]);
  });

  it("closes on Escape or a second ⌘K without running anything", () => {
    const m = mount();
    press(m.input, "Escape");
    press(m.input, "k", { metaKey: true });
    expect(m.log).toEqual(["close", "close"]);
  });

  it("says so when nothing matches, and Enter then does nothing", () => {
    const m = mount();
    type(m.input, "zzzz");
    expect(rows(m.el)).toEqual([]);
    expect(m.el.querySelector(".cmdk__empty")?.textContent).toContain("zzzz");
    press(m.input, "Enter");
    expect(m.log).toEqual([]);
  });

  it("keeps its keys from the canvas shortcuts behind it", () => {
    const m = mount();
    const reached: string[] = [];
    const onKey = (e: KeyboardEvent): void => void reached.push(e.key);
    window.addEventListener("keydown", onKey);
    press(m.input, "n");
    press(m.input, "Backspace");
    window.removeEventListener("keydown", onKey);
    expect(reached).toEqual([]);
  });
});
