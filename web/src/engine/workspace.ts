import type { Palette } from "../types";
import { apiBase } from "../host";
import { DEFAULT_BOARD_ID, isPalette } from "./boardSync";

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

type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;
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

export const SIDEBAR_KEY = "desk.sidebar.open";
export const ACTIVE_BOARD_KEY = "desk.board.active";
const WIDE_VIEWPORT_PX = 1024;

/** Saved choice, else open on desktop-width viewports and collapsed on narrow ones. */
export const sidebarOpenDefault = (stored: string | null, viewportWidth: number): boolean =>
  stored === null ? viewportWidth >= WIDE_VIEWPORT_PX : stored === "1";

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

  async createProject(name: string): Promise<string | null> {
    const out = await this.call("/v1/projects", "POST", { name });
    return isObj(out) ? str(out.id) : null;
  }

  async createBoard(projectId: string, name: string): Promise<string | null> {
    const out = await this.call("/v1/boards", "POST", { projectId, name });
    return isObj(out) ? str(out.id) : null;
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
