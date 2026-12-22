import type { Palette } from "../../../src/domain/board-values";
import { isAgentEvent, type DeskEvent } from "./server-sync/deskEvents";
import { DEFAULT_BOARD_SLUG, DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";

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

export const SEED_WORKSPACE: Workspace = {
  projects: [{ id: DEFAULT_PROJECT_SLUG, name: "Default" }],
  boards: [{ id: DEFAULT_BOARD_SLUG, projectId: DEFAULT_PROJECT_SLUG, name: "Main", settled: false, cardCount: 0, openMarks: 0 }],
};

export interface SettledBoardItem {
  readonly board: BoardSummary;
  readonly projectName: string;
}

export function projectGroups(ws: Workspace, hidden: ReadonlySet<string> = new Set()): ProjectGroup[] {
  const visible = ws.boards.filter((b) => !hidden.has(b.id));
  return ws.projects
    .filter((p) => !hidden.has(`project:${p.id}`))
    .map((project) => {
      const own = visible.filter((b) => b.projectId === project.id);
      return { project, active: own.filter((b) => !b.settled), settled: own.filter((b) => b.settled) };
    });
}

export function settledBoards(groups: readonly ProjectGroup[]): SettledBoardItem[] {
  return groups.flatMap(({ project, settled }) => settled.map((board) => ({ board, projectName: project.name })));
}

export const patchBoard = (ws: Workspace, id: string, patch: Partial<BoardSummary>): Workspace => ({
  ...ws,
  boards: ws.boards.map((b) => (b.id === id ? { ...b, ...patch } : b)),
});

export interface FeedItem {
  readonly boardId: string;
  readonly boardName: string;
  readonly projectId: string;
  readonly cardId: string;
  readonly title: string;
  readonly kind: string;
  readonly updatedAt: string;
}

export interface BoardActivity {
  readonly marksOnly?: boolean;
  readonly boardId: string;
  readonly agent: boolean;
}

export function boardActivityOf(ev: DeskEvent): BoardActivity | null {
  if (ev.type !== "workspace.updated" || typeof ev.data.boardId !== "string" || ev.data.boardId === "") return null;
  return { boardId: ev.data.boardId, agent: isAgentEvent(ev), ...(ev.data.marksOnly === true ? { marksOnly: true } : {}) };
}

export function nextUnread(unread: ReadonlySet<string>, activity: BoardActivity, activeBoardId: string): ReadonlySet<string> {
  if (!activity.agent || activity.boardId === activeBoardId || unread.has(activity.boardId)) return unread;
  return new Set([...unread, activity.boardId]);
}

export function markSeen(unread: ReadonlySet<string>, boardId: string): ReadonlySet<string> {
  if (!unread.has(boardId)) return unread;
  return new Set([...unread].filter((id) => id !== boardId));
}

export const unreadTitle = (base: string, count: number): string => (count > 0 ? `(${count}) ${base}` : base);

export function boardOrder(groups: readonly ProjectGroup[]): string[] {
  return [...groups.flatMap((g) => g.active), ...settledBoards(groups).map(({ board }) => board)].map((b) => b.id);
}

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

export function boardSwitchStep(e: SwitchKey): -1 | 0 | 1 {
  if (!e.altKey || e.ctrlKey || e.shiftKey) return 0;
  if (e.metaKey) return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  return e.code === "BracketLeft" ? -1 : e.code === "BracketRight" ? 1 : 0;
}

export function boardJumpIndex(e: SwitchKey): number | null {
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(e.code);
  return digit ? Number(digit[1]) - 1 : null;
}

export const isNewBoardKey = (e: SwitchKey): boolean => e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyN";

export const SIDEBAR_KEY = "desk.sidebar.open";
export const ACTIVE_BOARD_KEY = "desk.board.active";
const WIDE_VIEWPORT_PX = 1024;
export const DRAWER_MAX_PX = 768;

export const sidebarOpenDefault = (stored: string | null, viewportWidth: number): boolean => {
  if (viewportWidth <= DRAWER_MAX_PX) return false;
  return stored === null ? viewportWidth >= WIDE_VIEWPORT_PX : stored === "1";
};

export function relativeAge(iso: string, nowMs: number): string {
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
