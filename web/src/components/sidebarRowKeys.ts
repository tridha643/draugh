import type { KeyboardEvent } from "react";
import type { SidebarEdit } from "./sidebarEdit";

export const SIDEBAR_ROWS = ".ws-project__toggle, .ws-board__open, .ws-settled__toggle";

export const sidebarRenameTarget = (row: HTMLElement): SidebarEdit | null => {
  const boardId = row.closest<HTMLElement>("[data-board-id]")?.dataset.boardId;
  if (boardId) return { kind: "rename-board", id: boardId };
  const projectId = row.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
  if (projectId && row.matches(".ws-project__toggle")) return { kind: "rename-project", id: projectId };
  return null;
};

export const sidebarKeyRow = (e: KeyboardEvent<HTMLElement>): HTMLElement | null =>
  e.target instanceof HTMLElement && e.target.matches(SIDEBAR_ROWS) && !e.altKey && !e.metaKey && !e.ctrlKey ? e.target : null;

export function toggleSidebarRow(row: HTMLElement, key: "ArrowLeft" | "ArrowRight"): void {
  if (row.matches(".ws-board__open")) {
    if (key === "ArrowLeft") row.closest("section")?.querySelector<HTMLElement>(".ws-project__toggle, .ws-settled__toggle")?.focus();
    return;
  }
  const expanded = row.getAttribute("aria-expanded") === "true";
  const wantExpanded = key === "ArrowRight";
  if (expanded !== wantExpanded) row.click();
}

export function focusSidebarRow(container: HTMLElement | null, delta: 1 | -1): void {
  if (!container) return;
  const buttons = [...container.querySelectorAll<HTMLButtonElement>(SIDEBAR_ROWS)];
  if (buttons.length === 0) return;
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = current === -1 ? (delta > 0 ? 0 : buttons.length - 1) : (current + delta + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

export const SIDEBAR_ROW_STEP = new Map<string, 1 | -1>([
  ["ArrowDown", 1],
  ["ArrowUp", -1],
]);
