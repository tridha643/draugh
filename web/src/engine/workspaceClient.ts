import { apiBase } from "../host";
import { DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";
import { isObj, isPalette } from "./loose";
import { boardPath } from "./server-sync/cardUrls";
import type { Palette } from "../../../src/domain/board-values";
import type { ProjectRecord, BoardSummary, Workspace, FeedItem } from "./workspace";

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

export function toWorkspace(v: unknown): Workspace | null {
  if (!isObj(v) || !Array.isArray(v.projects) || !Array.isArray(v.boards)) return null;
  const palette = isPalette(v.palette) ? v.palette : null;
  return {
    projects: v.projects.flatMap(toProject),
    boards: v.boards.flatMap(toBoard),
    ...(palette ? { palette } : {}),
  };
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
      projectId: str(v.projectId) ?? DEFAULT_PROJECT_SLUG,
      cardId,
      title: str(v.title) ?? cardId,
      kind: str(v.kind) ?? "html",
      updatedAt: str(v.updatedAt) ?? "",
    },
  ];
}

export function toFeed(v: unknown): FeedItem[] | null {
  return isObj(v) && Array.isArray(v.items) ? v.items.flatMap(toFeedItem) : null;
}

const JSON_HEADERS = { "content-type": "application/json" };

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

  setPalette(palette: Palette, boardId: string): Promise<unknown> {
    return this.call(boardPath("/v1/palette", boardId), "PUT", { palette });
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
