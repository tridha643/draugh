// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardSummary, ProjectGroup } from "../engine/workspace";
import { WorkspaceSidebar, type WorkspaceSidebarProps } from "./WorkspaceSidebar";

const roots: Array<{ root: Root; el: HTMLElement }> = [];

afterEach(() => {
  for (const { root, el } of roots.splice(0)) {
    flushSync(() => root.unmount());
    el.remove();
  }
});

const board = (id: string, name: string, projectId: string, settled = false): BoardSummary => ({
  id,
  name,
  projectId,
  settled,
  cardCount: 2,
  openMarks: id === "b-active" ? 1 : 0,
});

const sampleGroups: readonly ProjectGroup[] = [
  {
    project: { id: "default", name: "Default" },
    active: [],
    settled: [board("main", "Main board", "default", true)],
  },
  {
    project: { id: "composio", name: "Composio" },
    active: [
      board("b-active", "Composio Link v1 — Low-Level Design", "composio"),
      board("b-second", "Billing Flow", "composio"),
    ],
    settled: [],
  },
];

function mount(overrides: Partial<WorkspaceSidebarProps> = {}) {
  const callbacks = {
    onToggle: vi.fn(),
    onSelect: vi.fn(),
    onCreateProject: vi.fn(),
    onRenameProject: vi.fn(),
    onDeleteProject: vi.fn(),
    onCreateBoard: vi.fn(),
    onRenameBoard: vi.fn(),
    onSettle: vi.fn(),
    onDeleteBoard: vi.fn(),
    onOpenFeed: vi.fn(),
  };
  const props: WorkspaceSidebarProps = {
    groups: sampleGroups,
    activeBoardId: "b-active",
    unread: new Set(),
    open: true,
    ...callbacks,
    ...overrides,
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  flushSync(() => root.render(createElement(WorkspaceSidebar, props)));
  return { el, callbacks };
}

function setInput(input: HTMLInputElement, text: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  flushSync(() => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("WorkspaceSidebar", () => {
  it("places active projects ahead of an empty Default project and collapses empty Default", () => {
    const { el } = mount();
    const projectIds = [...el.querySelectorAll<HTMLElement>(".ws-project")].map((s) => s.dataset.projectId);
    expect(projectIds).toEqual(["composio", "default"]);
    const defaultToggle = el.querySelector<HTMLButtonElement>('[data-project-id="default"] .ws-project__toggle');
    expect(defaultToggle?.getAttribute("aria-expanded")).toBe("false");
    const activeOpen = el.querySelector<HTMLButtonElement>('[data-board-id="b-active"] .ws-board__open');
    expect(activeOpen?.title).toBe("Composio Link v1 — Low-Level Design");
  });

  it("filters active and settled boards live and clears on Escape", () => {
    const { el } = mount();
    const search = el.querySelector<HTMLInputElement>(".ws-search__input");
    if (!search) throw new Error("missing filter input");

    setInput(search, "main");
    expect([...el.querySelectorAll<HTMLElement>(".ws-board")].map((b) => b.dataset.boardId)).toEqual(["main"]);

    setInput(search, "zzz-no-match");
    expect(el.querySelector(".ws-empty--filter")?.textContent).toContain("zzz-no-match");

    flushSync(() => {
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(search.value).toBe("");
    expect(el.querySelectorAll('[data-board-id="b-active"]').length).toBe(1);
  });

  it("opens the row overflow menu and requires two-step confirmation before deleting a board", () => {
    const { el, callbacks } = mount();
    const more = el.querySelector<HTMLButtonElement>('[data-board-id="b-second"] .ws-board__more');
    if (!more) throw new Error("missing row menu trigger");

    flushSync(() => more.click());
    const menu = el.querySelector<HTMLElement>('[data-board-id="b-second"] .ws-menu');
    expect(menu).not.toBeNull();

    const del = menu?.querySelector<HTMLButtonElement>(".ws-menu__item--danger");
    if (!del) throw new Error("missing delete item");
    expect(del.textContent).toContain("Delete");

    // First click arms confirmation instead of deleting immediately.
    flushSync(() => del.click());
    expect(callbacks.onDeleteBoard).not.toHaveBeenCalled();
    expect(del.textContent).toContain("Confirm delete");

    // Second click commits deletion.
    flushSync(() => del.click());
    expect(callbacks.onDeleteBoard).toHaveBeenCalledWith("b-second");
  });

  it("supports settling a board from the menu and creating a project from the footer", () => {
    const { el, callbacks } = mount();
    const more = el.querySelector<HTMLButtonElement>('[data-board-id="b-active"] .ws-board__more');
    if (!more) throw new Error("missing row menu trigger");
    flushSync(() => more.click());
    const settleBtn = el.querySelector<HTMLButtonElement>('[data-action="settle"]');
    if (!settleBtn) throw new Error("missing settle menu item");
    flushSync(() => settleBtn.click());
    expect(callbacks.onSettle).toHaveBeenCalledWith("b-active", true);

    const newProjBtn = el.querySelector<HTMLButtonElement>(".ws-foot__new");
    if (!newProjBtn) throw new Error("missing new project footer button");
    flushSync(() => newProjBtn.click());
    const input = el.querySelector<HTMLInputElement>(".ws-input");
    if (!input) throw new Error("missing inline project name input");
    setInput(input, "Experiments");
    flushSync(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(callbacks.onCreateProject).toHaveBeenCalledWith("Experiments");
  });
});
