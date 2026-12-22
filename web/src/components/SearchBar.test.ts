// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { SearchBar } from "./SearchBar";

it("counts matches and says when there are none", () => {
  const el = document.createElement("div");
  const root = createRoot(el);
  const status = (query: string, matchCount: number) => {
    flushSync(() => root.render(createElement(SearchBar, { query, matchCount, totalCount: 5, onChange: vi.fn(), onSubmit: vi.fn(), onClose: vi.fn() })));
    return el.querySelector('[role="status"]')?.textContent;
  };
  expect(status("", 5)).toBe("5");
  expect(status("seat", 2)).toBe("2/5");
  expect(status("zzz", 0)).toBe("No matches");
  flushSync(() => root.unmount());
});
