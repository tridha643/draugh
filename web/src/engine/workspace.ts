import type { Palette } from "../types";
import { apiBase } from "../host";
import { DEFAULT_BOARD_ID, isAgentEvent, isPalette, type DeskEvent } from "./boardSync";
import { isObj } from "./loose";

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
}

export interface BoardSummary {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly settled: boolean;
  readonly cardCount: number;
  readonly openMarks: number;
}

export interface Workspace {
  readonly projects: readonly ProjectRecord[];
  readonly boards: readonly BoardSummary[];
  readonly palette?: Palette | null;
}

export interface ProjectGroup {
  readonly project: ProjectRecord;
  readonly active: readonly BoardSummary[];
  readonly settled: readonly BoardSummary[];
}

export const DEFAULT_PROJECT_ID = "default";

/** What the sidebar shows before `GET /v1/workspace` answers, and in standalone dev with no daemon. */
export const SEED_WORKSPACE: Workspace = {
  projects: [{ id: DEFAULT_PROJECT_ID, name: "Default" }],
  boards: [{ id: DEFAULT_BOARD_ID, projectId: DEFAULT_PROJECT_ID, name: "Main", settled: false, cardCount: 0, openMarks: 0 }],
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function toProject(v: unknown): ProjectRecord[] {
  if (!isObj(v)) return [];
  const id = str(v.id);
  return id ? [{ id, name: str(v.name) ?? id }] : [];
}

function toBoard(v: unknown): BoardSummary[] {
  if (!isObj(v)) return [];
  const id = str(v.id);
  const projectId = str(v.projectId);
  if (!id || !projectId) return [];
  return [{ id, projectId, name: str(v.name) ?? id, settled: v.settled === true, cardCount: count(v.cardCount), openMarks: count(v.openMarks) }];
}

/** `GET /v1/workspace` body, or null when it is not a workspace at all. */
export function toWorkspace(v: unknown): Workspace | null {
  if (!isObj(v) || !Array.isArray(v.projects) || !Array.isArray(v.boards)) return null;
  const palette = isPalette(v.palette) ? v.palette : null;
  return {
    projects: v.projects.flatMap(toProject),
    boards: v.boards.flatMap(toBoard),
    ...(palette ? { palette } : {}),
  };
}

export interface SettledBoardItem {
  readonly board: BoardSummary;
  readonly projectName: string;
}

/** Projects in registry order, each with its active and settled boards; `hidden` boards (pending delete) drop out. */
export function projectGroups(ws: Workspace, hidden: ReadonlySet<string> = new Set()): ProjectGroup[] {
  const visible = ws.boards.filter((b) => !hidden.has(b.id));
  return ws.projects
    .filter((p) => !hidden.has(`project:${p.id}`))
    .map((project) => {
      const own = visible.filter((b) => b.projectId === project.id);
      return { project, active: own.filter((b) => !b.settled), settled: own.filter((b) => b.settled) };
    });
}

/** Every settled board across all visible projects, flattened into one list in project order. */
export function settledBoards(groups: readonly ProjectGroup[]): SettledBoardItem[] {
  return groups.flatMap(({ project, settled }) => settled.map((board) => ({ board, projectName: project.name })));
}

export const patchBoard = (ws: Workspace, id: string, patch: Partial<BoardSummary>): Workspace => ({
  ...ws,
  boards: ws.boards.map((b) => (b.id === id ? { ...b, ...patch } : b)),
});

/** `?board=` wins, then the last board this browser had open, then `main`. */
export function initialBoardId(search: string, stored: string | null): string {
  return new URLSearchParams(search).get("board") || stored || DEFAULT_BOARD_ID;
}

/** The location search with `board` set (dropped for `main`) and every other parameter kept. */
export function searchWithBoard(search: string, board: string): string {
  const params = new URLSearchParams(search);
  if (board === DEFAULT_BOARD_ID) params.delete("board");
  else params.set("board", board);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** One card from `GET /v1/feed`: the newest cards across every active board. */
export interface FeedItem {
  readonly boardId: string;
  readonly boardName: string;
  readonly projectId: string;
  readonly cardId: string;
  readonly title: string;
  readonly kind: string;
  readonly updatedAt: string;
}

function toFeedItem(v: unknown): FeedItem[] {
  if (!isObj(v)) return [];
  const boardId = str(v.boardId);
  const cardId = str(v.cardId);
  if (!boardId || !cardId) return [];
  return [
    {
      boardId,
      boardName: str(v.boardName) ?? boardId,
      projectId: str(v.projectId) ?? DEFAULT_PROJECT_ID,
      cardId,
      title: str(v.title) ?? cardId,
      kind: str(v.kind) ?? "html",
      updatedAt: str(v.updatedAt) ?? "",
    },
  ];
}

/** `GET /v1/feed` body, or null when it is not a feed. */
export function toFeed(v: unknown): FeedItem[] | null {
  return isObj(v) && Array.isArray(v.items) ? v.items.flatMap(toFeedItem) : null;
}

/** Board activity carried by a `workspace.updated` event: which board changed and whether an agent did it. */
export interface BoardActivity {
  readonly marksOnly?: boolean;
  readonly boardId: string;
  readonly agent: boolean;
}

/** The board a `workspace.updated` event reports activity on, or null for registry-only changes. */
export function boardActivityOf(ev: DeskEvent): BoardActivity | null {
  if (ev.type !== "workspace.updated" || typeof ev.data.boardId !== "string" || ev.data.boardId === "") return null;
  return { boardId: ev.data.boardId, agent: isAgentEvent(ev), ...(ev.data.marksOnly === true ? { marksOnly: true } : {}) };
}

/** Boards with agent activity the human has not looked at: background boards gain a badge, the open board never does. */
export function nextUnread(unread: ReadonlySet<string>, activity: BoardActivity, activeBoardId: string): ReadonlySet<string> {
  if (!activity.agent || activity.boardId === activeBoardId || unread.has(activity.boardId)) return unread;
  return new Set([...unread, activity.boardId]);
}

/** `unread` without `boardId`, or the same set when it was not there. */
export function markSeen(unread: ReadonlySet<string>, boardId: string): ReadonlySet<string> {
  if (!unread.has(boardId)) return unread;
  return new Set([...unread].filter((id) => id !== boardId));
}

/** Tab title with Sideshow's unread counter: `(2) Draugh`. */
export const unreadTitle = (base: string, count: number): string => (count > 0 ? `(${count}) ${base}` : base);

/** Boards in sidebar order: every project's active boards, then the settled section. */
export function boardOrder(groups: readonly ProjectGroup[]): string[] {
  return [...groups.flatMap((g) => g.active), ...settledBoards(groups).map(({ board }) => board)].map((b) => b.id);
}

/** The board `step` places from `activeId` in sidebar order, or null at either end (or with no boards). */
export function adjacentBoardId(groups: readonly ProjectGroup[], activeId: string, step: -1 | 1): string | null {
  const order = boardOrder(groups);
  const at = order.indexOf(activeId);
  return order[at === -1 ? 0 : at + step] ?? null;
}

interface SwitchKey {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

/** Cmd+Option+Up/Down (Sideshow's session switch), or Alt+[ / Alt+] where Cmd is unavailable: -1 or 1, else 0. */
export function boardSwitchStep(e: SwitchKey): -1 | 0 | 1 {
  if (!e.altKey || e.ctrlKey || e.shiftKey) return 0;
  if (e.metaKey) return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  return e.code === "BracketLeft" ? -1 : e.code === "BracketRight" ? 1 : 0;
}

/** Alt+1..9 jumps to the board at that sidebar position; matched by physical key because Option rewrites the character on macOS. */
export function boardJumpIndex(e: SwitchKey): number | null {
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(e.code);
  return digit ? Number(digit[1]) - 1 : null;
}

/** Alt+N starts a new board in the active board's project (plain N is the sticky-note tool). */
export const isNewBoardKey = (e: SwitchKey): boolean => e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyN";

export const SIDEBAR_KEY = "desk.sidebar.open";
export const ACTIVE_BOARD_KEY = "desk.board.active";
const WIDE_VIEWPORT_PX = 1024;
/** At or below this width the sidebar is a slide-out drawer over a scrim, closed after picking a board. */
export const DRAWER_MAX_PX = 768;

/** Closed on drawer-width viewports (the drawer would cover the board), else the saved choice, else open when wide. */
export const sidebarOpenDefault = (stored: string | null, viewportWidth: number): boolean => {
  if (viewportWidth <= DRAWER_MAX_PX) return false;
  return stored === null ? viewportWidth >= WIDE_VIEWPORT_PX : stored === "1";
};

/** Short age for feed rows: `just now`, `5m ago`, `3h ago`, `2d ago`; empty for an unreadable timestamp. */
export function relativeAge(iso: string, nowMs: number): string {
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

const JSON_HEADERS = { "content-type": "application/json" };

/** `/v1/workspace`, `/v1/projects`, and `/v1/boards`; every call resolves to null when offline or rejected. `keepalive` lets a delete flushed on `pagehide` finish. */
export class WorkspaceClient {
  constructor(private readonly base = apiBase()) {}

  private async call(path: string, method = "GET", body?: unknown): Promise<unknown> {
    try {
      const res = await fetch(`${this.base}${path}`, { method, headers: JSON_HEADERS, keepalive: true, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return res.ok ? ((await res.json()) as unknown) : null;
    } catch {
      return null;
    }
  }

  async load(): Promise<Workspace | null> {
    return toWorkspace(await this.call("/v1/workspace"));
  }

  async feed(limit = 40): Promise<FeedItem[] | null> {
    return toFeed(await this.call(`/v1/feed?limit=${limit}`));
  }

  async createProject(name: string): Promise<string | null> {
    const out = await this.call("/v1/projects", "POST", { name });
    return isObj(out) ? str(out.id) : null;
  }

  async createBoard(projectId: string, name: string): Promise<BoardSummary | null> {
    const out = await this.call("/v1/boards", "POST", { projectId, name });
    return toBoard(out)[0] ?? null;
  }

  async renameProject(id: string, name: string): Promise<boolean> {
    return (await this.call(`/v1/projects/${encodeURIComponent(id)}`, "PATCH", { name })) !== null;
  }

  async updateBoard(id: string, patch: { readonly name?: string; readonly settled?: boolean }): Promise<boolean> {
    return (await this.call(`/v1/boards/${encodeURIComponent(id)}`, "PATCH", patch)) !== null;
  }

  async deleteProject(id: string): Promise<boolean> {
    return (await this.call(`/v1/projects/${encodeURIComponent(id)}`, "DELETE")) !== null;
  }

  async deleteBoard(id: string): Promise<boolean> {
    return (await this.call(`/v1/boards/${encodeURIComponent(id)}`, "DELETE")) !== null;
  }
}
