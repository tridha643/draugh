// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import type { TraceStep } from "../engine/trace";
import { TraceTimeline } from "./TraceTimeline";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const style = document.createElement("style");
  style.textContent = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");
  document.head.append(style);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const render = async (step: Partial<TraceStep>): Promise<HTMLElement> => {
  const client = new DeskClient();
  vi.spyOn(client, "trace").mockResolvedValue([{ kind: "prompt", title: "Check the totals", ...step }]);
  await act(async () => root.render(createElement(TraceTimeline, { client, rev: 1, cardIds: new Set<string>(), onFocusCard: () => {}, onClose: () => {} })));
  return host.querySelector<HTMLElement>(".trace-step")!;
};
const styleOf = (row: HTMLElement, part: string): CSSStyleDeclaration => getComputedStyle(row.querySelector(`.trace-step__${part}`)!);

it.each([
  ["error", "Failed"],
  ["running", "Running"],
] as const)("shows the outcome of a prompt with status %s", async (status, label) => {
  const row = await render({ status });
  expect(row.querySelector(".trace-step__kind")?.textContent).toBe(label);
  expect(styleOf(row, "kind").display).not.toBe("none");
  expect(styleOf(row, "dot").display).not.toBe("none");
});

it("hides the redundant Prompt label under the You heading", async () => {
  expect(styleOf(await render({}), "kind").display).toBe("none");
});

it("clamps a long prompt only until it is opened", async () => {
  const row = await render({ title: "long ".repeat(48), detail: "full text" });
  const button = row.querySelector("button")!;
  expect(styleOf(row, "title").getPropertyValue("-webkit-line-clamp")).toBe("3");
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(styleOf(row, "title").getPropertyValue("-webkit-line-clamp")).toBe("");
});

it("shows a long prompt in full when there is nothing to open", async () => {
  expect(styleOf(await render({ title: "long ".repeat(48) }), "title").getPropertyValue("-webkit-line-clamp")).toBe("");
});

it("names a prompt button whose title is blank", async () => {
  const row = await render({ title: " ", detail: "full text" });
  expect(row.querySelector("button .trace-step__title")?.textContent).toBe("Prompt");
});
