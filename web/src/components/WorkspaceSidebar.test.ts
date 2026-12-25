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
    palette: "night",
    onPalette: vi.fn(),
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

    flushSync(() => del.click());
    expect(callbacks.onDeleteBoard).not.toHaveBeenCalled();
    expect(del.textContent).toContain("Confirm delete");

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

  const press = (target: Element | Window, init: KeyboardEventInit): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    flushSync(() => {
      target.dispatchEvent(event);
    });
    return event;
  };
  const rowButton = (el: HTMLElement, boardId: string): HTMLButtonElement => {
    const button = el.querySelector<HTMLButtonElement>(`[data-board-id="${boardId}"] .ws-board__open`);
    if (!button) throw new Error(`missing row ${boardId}`);
    return button;
  };

  it("walks project headers and boards with Up/Down", () => {
    const { el } = mount();
    const first = rowButton(el, "b-active");
    first.focus();
    press(first, { key: "ArrowUp" });
    expect(document.activeElement?.classList.contains("ws-project__toggle")).toBe(true);
    expect(document.activeElement?.textContent).toContain("Composio");
    press(document.activeElement ?? el, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
  });

  it("collapses and expands a project with Left/Right and Left from a board jumps to its project", () => {
    const { el } = mount();
    const board = rowButton(el, "b-active");
    board.focus();
    press(board, { key: "ArrowLeft" });
    const toggle = document.activeElement ?? el;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    press(toggle, { key: "ArrowLeft" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(el.querySelector('[data-board-id="b-active"]')).toBeNull();
    press(toggle, { key: "ArrowRight" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelector('[data-board-id="b-active"]')).not.toBeNull();
  });

  it("renames the focused board on F2 and commits through the inline input", () => {
    const { el, callbacks } = mount();
    const board = rowButton(el, "b-second");
    board.focus();
    press(board, { key: "F2" });
    const input = el.querySelector<HTMLInputElement>(".ws-input");
    if (!input) throw new Error("missing rename input");
    expect(input.value).toBe("Billing Flow");
    setInput(input, "Invoices");
    press(input, { key: "Enter" });
    expect(callbacks.onRenameBoard).toHaveBeenCalledWith("b-second", "Invoices");
  });

  it("keeps arrows, F2 and Alt+N inside a rename input from acting on the sidebar", () => {
    const { el } = mount();
    const board = rowButton(el, "b-second");
    board.focus();
    press(board, { key: "F2" });
    const input = el.querySelector<HTMLInputElement>(".ws-input");
    if (!input) throw new Error("missing rename input");
    press(input, { key: "ArrowLeft" });
    press(input, { key: "F2" });
    press(input, { key: "n", code: "KeyN", altKey: true });
    expect(el.querySelectorAll(".ws-input").length).toBe(1);
    expect(el.querySelector<HTMLInputElement>(".ws-input")?.value).toBe("Billing Flow");
  });

  it("returns focus to the canvas on Escape without reaching window handlers", () => {
    const { el } = mount();
    const board = rowButton(el, "b-active");
    board.focus();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    press(board, { key: "Escape" });
    window.removeEventListener("keydown", seen);
    expect(document.activeElement).not.toBe(board);
    expect(seen).not.toHaveBeenCalled();
  });

  it("does not swallow arrows when focus is outside the sidebar", () => {
    mount();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    press(document.body, { key: "ArrowLeft" });
    window.removeEventListener("keydown", seen);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("leaves Alt+N alone while a modal is open", () => {
    const { el } = mount();
    el.appendChild(document.createElement("dialog")).showModal();
    const event = press(window, { key: "n", code: "KeyN", altKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(el.querySelector(".ws-input")).toBeNull();
  });

  it("starts a new board in the active board's project on Alt+N, even from a collapsed project", () => {
    const { el, callbacks } = mount();
    const toggle = el.querySelector<HTMLButtonElement>('[data-project-id="composio"] .ws-project__toggle');
    if (!toggle) throw new Error("missing project toggle");
    flushSync(() => toggle.click());
    expect(el.querySelector('[data-board-id="b-active"]')).toBeNull();

    const event = press(window, { key: "˜", code: "KeyN", altKey: true });
    expect(event.defaultPrevented).toBe(true);
    const input = el.querySelector<HTMLInputElement>('[data-project-id="composio"] .ws-input');
    if (!input) throw new Error("missing new board input");
    setInput(input, "Roadmap");
    press(input, { key: "Enter" });
    expect(callbacks.onCreateBoard).toHaveBeenCalledWith("composio", "Roadmap");
  });

  it("opens a closed sidebar on Alt+N but ignores it while typing in the filter", () => {
    const { el, callbacks } = mount();
    const search = el.querySelector<HTMLInputElement>(".ws-search__input");
    if (!search) throw new Error("missing filter input");
    press(search, { key: "˜", code: "KeyN", altKey: true });
    expect(el.querySelector(".ws-input")).toBeNull();
    expect(callbacks.onToggle).not.toHaveBeenCalled();
  });

  it("moves through a row menu with the arrow keys and returns to its button on Escape", async () => {
    const { el } = mount();
    const more = el.querySelector<HTMLButtonElement>('[data-board-id="b-second"] .ws-board__more');
    if (!more) throw new Error("missing row menu trigger");
    flushSync(() => more.click());
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Settle board"));
    press(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Rename");
    press(document.activeElement!, { key: "ArrowUp" });
    press(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Delete");
    press(document.activeElement!, { key: "Escape" });
    await vi.waitFor(() => expect(document.activeElement).toBe(more));
    expect(el.querySelector(".ws-menu")).toBeNull();
  });

  it("keeps focus on the row after a rename ends from the keyboard", async () => {
    const { el } = mount();
    const row = () => el.querySelector<HTMLButtonElement>('[data-board-id="b-second"] .ws-board__open');
    row()?.focus();
    press(row()!, { key: "F2" });
    expect(press(el.querySelector(".ws-input")!, { key: "Escape" }).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(row()));
  });
  it("lets Escape close an open row menu before it clears the filter, and keeps both from window handlers", () => {
    const { el } = mount();
    const search = el.querySelector<HTMLInputElement>(".ws-search__input");
    if (!search) throw new Error("missing filter input");
    setInput(search, "bill");
    flushSync(() => el.querySelector<HTMLButtonElement>('[data-board-id="b-second"] .ws-board__more')?.click());
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    press(rowButton(el, "b-second"), { key: "Escape" });
    expect(el.querySelector(".ws-menu")).toBeNull();
    expect(search.value).toBe("bill");
    press(rowButton(el, "b-second"), { key: "Escape" });
    window.removeEventListener("keydown", seen);
    expect(search.value).toBe("");
    expect(seen).not.toHaveBeenCalled();
  });

  it("renames a focused project header on F2 and leaves modified or board-row arrows alone", () => {
    const { el, callbacks } = mount();
    const toggle = el.querySelector<HTMLButtonElement>('[data-project-id="composio"] .ws-project__toggle');
    if (!toggle) throw new Error("missing project toggle");
    const board = rowButton(el, "b-active");
    board.focus();
    expect(press(board, { key: "ArrowRight" }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(board);
    expect(press(board, { key: "ArrowLeft", altKey: true }).defaultPrevented).toBe(false);
    expect(press(board, { key: "F2", metaKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(board);
    toggle.focus();
    expect(press(toggle, { key: "ArrowRight" }).defaultPrevented).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(press(toggle, { key: "F2" }).defaultPrevented).toBe(true);
    const input = el.querySelector<HTMLInputElement>('[data-project-id="composio"] .ws-input');
    if (!input) throw new Error("missing project rename input");
    expect(input.value).toBe("Composio");
    setInput(input, "Platform");
    press(input, { key: "Enter" });
    expect(callbacks.onRenameProject).toHaveBeenCalledWith("composio", "Platform");
  });

  it("adds a board inline under a project, shows an empty project's placeholder, and never offers to delete Default", () => {
    const { el, callbacks } = mount({ groups: [...sampleGroups, { project: { id: "empty", name: "Empty" }, active: [], settled: [] }] });
    const section = (id: string) => el.querySelector<HTMLElement>(`[data-project-id="${id}"]`)!;
    expect(section("empty").querySelector(".ws-empty")?.textContent).toBe("No active boards");
    flushSync(() => section("empty").querySelector<HTMLButtonElement>(".ws-project__toggle")?.click());
    expect(section("empty").querySelector(".ws-empty")).toBeNull();
    flushSync(() => section("default").querySelector<HTMLButtonElement>('button[aria-label^="New board in Default"]')?.click());
    expect(section("default").querySelector(".ws-project__toggle")?.getAttribute("aria-expanded")).toBe("true");
    expect(section("default").querySelector(".ws-empty")).toBeNull();
    const input = section("default").querySelector<HTMLInputElement>(".ws-board .ws-input");
    if (!input) throw new Error("missing new board input");
    setInput(input, "Sketches");
    press(input, { key: "Enter" });
    expect(callbacks.onCreateBoard).toHaveBeenCalledWith("default", "Sketches");
    flushSync(() => section("default").querySelector<HTMLButtonElement>('button[aria-label="Actions for Default"]')?.click());
    expect([...section("default").querySelectorAll(".ws-menu button")].map((b) => b.textContent)).toEqual(["Rename"]);
    flushSync(() => section("empty").querySelector<HTMLButtonElement>('button[aria-label="Actions for Empty"]')?.click());
    expect(section("default").querySelector(".ws-menu")).toBeNull();
    expect(section("default").dataset.menuOpen).toBeUndefined();
    expect(section("empty").dataset.menuOpen).toBe("true");
    flushSync(() => section("empty").querySelector<HTMLButtonElement>(".ws-menu__item--danger")?.click());
    flushSync(() => section("empty").querySelector<HTMLButtonElement>(".ws-menu__item--danger")?.click());
    expect(callbacks.onDeleteProject).toHaveBeenCalledWith("empty");
    flushSync(() => section("composio").querySelector(".ws-project__toggle")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(section("composio").querySelector(".ws-project__row")?.hasAttribute("data-editing")).toBe(true);
  });
});
