// @vitest-environment happy-dom
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Desk } from "./Desk";
import type { App } from "./App";
import type { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { SEED_WORKSPACE, type Workspace } from "./engine/workspace";
import { WorkspaceClient } from "./engine/workspaceClient";

let app: ComponentProps<typeof App>;
let sidebar: ComponentProps<typeof WorkspaceSidebar>;
let onSidebarRender: ((props: ComponentProps<typeof WorkspaceSidebar>) => void) | null = null;
const AppView = (props: ComponentProps<typeof App>) => {
  app = props;
  return null;
};
const SidebarView = (props: ComponentProps<typeof WorkspaceSidebar>) => {
  sidebar = props;
  onSidebarRender?.(props);
  return null;
};
const renderDesk = () => flushSync(() => root.render(createElement(Desk, { AppView, SidebarView })));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  onSidebarRender = null;
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  window.history.replaceState(null, "", "/");
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("selects the created board immediately and ignores an older load even if the next load fails", async () => {
  const created = { ...SEED_WORKSPACE.boards[0], id: "new", projectId: "default", name: "New" };
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const originalLoad = WorkspaceClient.prototype.load;
  const loadDone: Promise<unknown>[] = [];
  vi.spyOn(WorkspaceClient.prototype, "load").mockImplementation(function (this: WorkspaceClient) {
    const result = originalLoad.call(this);
    loadDone.push(result);
    return result;
  });
  const fetch = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(Response.json(created))
    .mockResolvedValueOnce(new Response("", { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  renderDesk();
  sidebar.onCreateBoard("default", "New");
  await vi.waitFor(() => expect(app.boardId).toBe("new"));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/workspace", "/v1/boards", "/v1/workspace"]);
  finish(Response.json(SEED_WORKSPACE));
  await loadDone[0];
  await Promise.resolve();
  expect(app.boardId).toBe("new");
  expect(sidebar.groups[0]?.active.map((board) => board.id)).toContain("new");
  sidebar.onCreateBoard("default", "Rejected");
  await vi.waitFor(() => expect(host.textContent).toContain("Couldn’t create board"));
  expect(app.boardId).toBe("new");
});

it("says which workspace change failed and restores the sidebar even when the server can't be read", async () => {
  vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue(null);
  vi.spyOn(WorkspaceClient.prototype, "updateBoard").mockResolvedValue(false);
  vi.spyOn(WorkspaceClient.prototype, "createProject").mockResolvedValue(null);
  renderDesk();
  const name = () => sidebar.groups[0]?.active[0]?.name;
  flushSync(() => sidebar.onRenameBoard("main", "Renamed"));
  expect(name()).toBe("Renamed");
  await vi.waitFor(() => expect(host.textContent).toContain("Couldn’t rename “Main”"));
  await vi.waitFor(() => expect(name()).toBe("Main"));
  sidebar.onSettle("main", true);
  await vi.waitFor(() => expect(host.textContent).toContain("Couldn’t settle “Main”"));
  await vi.waitFor(() => expect(host.textContent).not.toContain("Settled “Main”"));
  expect(sidebar.groups[0]?.active[0]?.settled).toBe(false);
  sidebar.onCreateProject("Apps");
  await vi.waitFor(() => expect(host.textContent).toContain("Couldn’t create project"));
});

it("badges immediately and reloads the workspace and open feed once per burst", async () => {
  const load = vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue(SEED_WORKSPACE);
  const firstFeed = Promise.withResolvers<void>();
  const feed = vi.spyOn(WorkspaceClient.prototype, "feed").mockImplementation(async () => {
    firstFeed.resolve();
    return [];
  });
  renderDesk();
  flushSync(() => sidebar.onOpenFeed());
  await firstFeed.promise;
  expect(feed).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  for (let i = 0; i < 5; i++) {
    flushSync(() => app.onWorkspaceChange?.({ boardId: "other", agent: true }));
    flushSync(() => vi.advanceTimersByTime(40));
  }
  expect(sidebar.unread.has("other")).toBe(true);
  expect(feed).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
  flushSync(() => vi.advanceTimersByTime(150));
  expect(feed).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
  flushSync(() => app.onWorkspaceChange?.({ boardId: "other", agent: false, marksOnly: true }));
  flushSync(() => vi.advanceTimersByTime(150));
  expect(load).toHaveBeenCalledTimes(3);
  expect(feed).toHaveBeenCalledTimes(2);
});

it("opens a recent card's board and hands the card over once", async () => {
  const side = { ...SEED_WORKSPACE.boards[0]!, id: "side", name: "Side" };
  vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue({ ...SEED_WORKSPACE, boards: [...SEED_WORKSPACE.boards, side] });
  vi.spyOn(WorkspaceClient.prototype, "feed").mockResolvedValue([
    { boardId: "side", boardName: "Side", projectId: "default", cardId: "fare", title: "Fare", kind: "html", updatedAt: "" },
  ]);
  renderDesk();
  flushSync(() => sidebar.onOpenFeed());
  await vi.waitFor(() => expect(host.querySelector("[data-feed-item]")).not.toBeNull());
  flushSync(() => host.querySelector<HTMLButtonElement>("[data-feed-item]")?.click());
  await vi.waitFor(() => expect(app.boardId).toBe("side"));
  expect(app.revealCardId).toBe("fare");
  flushSync(() => app.onCardRevealed?.());
  expect(app.revealCardId).toBeNull();
});

it.each([true, false])("keeps a deleted Board's row hidden while a newer workspace read replaces its own, delete accepted: %s", async (accepted) => {
  const old = { ...SEED_WORKSPACE.boards[0]!, id: "old", name: "Old" };
  const before = { ...SEED_WORKSPACE, boards: [...SEED_WORKSPACE.boards, old] };
  const load = vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue(before);
  vi.spyOn(WorkspaceClient.prototype, "deleteBoard").mockResolvedValue(accepted);
  const hasOld = () => sidebar.groups.some((group) => group.active.some((board) => board.id === "old"));
  vi.useFakeTimers();
  renderDesk();
  await vi.advanceTimersByTimeAsync(1);
  expect(hasOld()).toBe(true);
  sidebar.onDeleteBoard("old");
  let answerDeletesRead!: (workspace: Workspace) => void;
  load.mockReturnValueOnce(new Promise((resolve) => (answerDeletesRead = resolve))).mockReturnValueOnce(new Promise(() => undefined));
  await vi.advanceTimersByTimeAsync(5000);
  expect(hasOld()).toBe(false);
  app.onWorkspaceChange?.(null);
  await vi.advanceTimersByTimeAsync(150);
  expect(load).toHaveBeenCalledTimes(3);
  answerDeletesRead(accepted ? SEED_WORKSPACE : before);
  await vi.advanceTimersByTimeAsync(1);
  expect(hasOld()).toBe(!accepted);
});

it("keeps Board navigation shortcuts out of a modal, including when focus falls back to the window", async () => {
  const side = { ...SEED_WORKSPACE.boards[0]!, id: "side" };
  vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue({ ...SEED_WORKSPACE, boards: [...SEED_WORKSPACE.boards, side] });
  const loaded = Promise.withResolvers<void>();
  onSidebarRender = (props) => {
    if (props.groups[0]?.active.length === 2) loaded.resolve();
  };
  renderDesk();
  await loaded.promise;
  expect(sidebar.groups[0]?.active).toHaveLength(2);
  const jump = (code: string) => flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, code })));
  const toggle = () => flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "b" })));
  const open = sidebar.open;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = "<p>Card</p>";
  document.body.append(frame);
  const forwarded = () => flushSync(() => window.dispatchEvent(new MessageEvent("message", {
    source: frame.contentWindow, origin: "null", data: { type: "desk:switch-board", step: 1 },
  })));
  const dialog = document.body.appendChild(document.createElement("dialog"));
  try {
    dialog.showModal();
    toggle();
    expect(sidebar.open).toBe(open);
    forwarded();
    jump("Digit2");
    jump("BracketRight");
    expect(app.boardId).toBe("main");
    dialog.close();
    toggle();
    expect(sidebar.open).toBe(!open);
    jump("BracketRight");
    expect(app.boardId).toBe("side");
    jump("Digit1");
    jump("Digit9");
    expect(app.boardId).toBe("main");
    forwarded();
    expect(app.boardId).toBe("side");
  } finally {
    frame.remove();
    dialog.remove();
  }
});

it("names the board in the tab title and gives each opened board its own history entry", async () => {
  const side = { ...SEED_WORKSPACE.boards[0]!, id: "side", name: "Checkout review" };
  vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue({ ...SEED_WORKSPACE, boards: [...SEED_WORKSPACE.boards, side] });
  const push = vi.spyOn(window.history, "pushState");
  renderDesk();
  await vi.waitFor(() => expect(document.title).toBe("Main · Draugh"));
  expect(push).not.toHaveBeenCalled();

  flushSync(() => sidebar.onSelect("side"));
  await vi.waitFor(() => expect(document.title).toBe("Checkout review · Draugh"));
  expect(push).toHaveBeenCalledTimes(1);
  expect(window.location.search).toBe("?board=side");

  window.history.replaceState(null, "", "/");
  const navigated = Promise.withResolvers<void>();
  const replace = vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    navigated.resolve();
    History.prototype.replaceState.apply(window.history, args);
  });
  window.dispatchEvent(new PopStateEvent("popstate"));
  await navigated.promise;
  expect(app.boardId).toBe("main");
  expect(replace).toHaveBeenCalledTimes(1);
  expect(push).toHaveBeenCalledTimes(1);
});

it("replaces the address of a board that no longer exists", async () => {
  window.history.replaceState(null, "", "/?board=gone");
  vi.spyOn(WorkspaceClient.prototype, "load").mockResolvedValue(SEED_WORKSPACE);
  const push = vi.spyOn(window.history, "pushState");
  renderDesk();
  await vi.waitFor(() => expect(window.location.search).toBe(""));
  expect(app.boardId).toBe("main");
  expect(push).not.toHaveBeenCalled();
});
