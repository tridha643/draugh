import { apiBase, hostSandboxOrigin } from "../../host";
import type { Card } from "../../types";
import type { Palette } from "../../../../src/domain/board-values";
import type { SnapshotScale } from "../../../../src/domain/snapshot-scale";
import { DEFAULT_BOARD_SLUG } from "../../../../src/domain/identifiers";

const env = import.meta.env as Record<string, string | undefined>;

export function sandboxOrigin(): string {
  const hostOrigin = hostSandboxOrigin();
  if (hostOrigin) return hostOrigin;
  if (env.VITE_DESK_SANDBOX) return env.VITE_DESK_SANDBOX.replace(/\/+$/, "");
  if (typeof location === "undefined") return "";
  return `${location.protocol}//${location.hostname}:4243`;
}

export function boardPath(path: string, board: string): string {
  if (board === DEFAULT_BOARD_SLUG) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}board=${encodeURIComponent(board)}`;
}

export function cardApiPath(cardId: string): string {
  return `/v1/cards/${encodeURIComponent(cardId)}`;
}

function cardApiUrl(cardId: string, suffix: string, board: string): string {
  return `${apiBase()}${boardPath(`${cardApiPath(cardId)}${suffix}`, board)}`;
}

export function cardBoard(card: Pick<Card, "url">): string {
  if (!card.url) return DEFAULT_BOARD_SLUG;
  return URL.parse(card.url, "http://desk.invalid")?.searchParams.get("board") || DEFAULT_BOARD_SLUG;
}

function cardRenderToken(card: Pick<Card, "url">): string | null {
  if (!card.url) return null;
  return URL.parse(card.url, "http://desk.invalid")?.searchParams.get("rt") || null;
}

function isLoopbackCardUrl(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(url);
}

function shouldUseBrowserOrigin(cardUrl: string | undefined): boolean {
  const isRemoteBrowser =
    typeof location !== "undefined" &&
    location.hostname !== "127.0.0.1" &&
    location.hostname !== "localhost";
  return isRemoteBrowser && (!cardUrl || isLoopbackCardUrl(cardUrl));
}

export function cardSandboxOrigin(card: Pick<Card, "url">): string {
  const hostOrigin = hostSandboxOrigin();
  if (hostOrigin) return hostOrigin;
  if (!shouldUseBrowserOrigin(card.url) && card.url) {
    const parsed = URL.parse(card.url);
    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) return parsed.origin;
  }
  return sandboxOrigin();
}

export function cardRawUrl(card: Pick<Card, "id" | "url">, board = cardBoard(card)): string {
  return cardApiUrl(card.id, "?raw=1", board);
}

export function sandboxUrl(
  card: Pick<Card, "id" | "rev" | "url">,
  palette: Palette,
  revSha?: string,
): string {
  const useBrowserOrigin = shouldUseBrowserOrigin(card.url);
  const fallbackBase = boardPath(
    `${sandboxOrigin()}/s/${encodeURIComponent(card.id)}`,
    cardBoard(card),
  );
  const base = !useBrowserOrigin && card.url ? card.url : fallbackBase;
  const params = new URLSearchParams({ palette, rev: revSha ?? String(card.rev) });
  if (useBrowserOrigin) {
    const rt = cardRenderToken(card);
    if (rt) params.set("rt", rt);
  }
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${params.toString()}`;
}

export function cardMarkdownUrl(card: Pick<Card, "id" | "url">): string {
  return cardApiUrl(card.id, "/markdown", cardBoard(card));
}

export async function fetchCardMarkdown(card: Pick<Card, "id" | "url">): Promise<string> {
  const response = await fetch(cardMarkdownUrl(card));
  if (!response.ok) throw new Error(`markdown export → ${response.status}`);
  return response.text();
}

export interface SnapshotView {
  readonly palette: Palette;
  readonly scale: SnapshotScale;
}

export function cardPngUrl(
  card: Pick<Card, "id" | "rev" | "pngUrl" | "url">, view?: SnapshotView & { readonly size: string; readonly attempt: number }, mainRev?: number,
): string {
  if (card.pngUrl) return card.pngUrl;
  const query = new URLSearchParams({ png: "1", rev: String(card.rev) });
  if (mainRev !== undefined) query.set("main", String(mainRev));
  if (view) {
    query.set("palette", view.palette);
    query.set("scale", String(view.scale));
    query.set("size", view.size);
    if (view.attempt > 0) query.set("attempt", String(view.attempt));
  }
  return cardApiUrl(card.id, `?${query}`, cardBoard(card));
}

export function cardPermalink(serverBase: string, board: string, card: Pick<Card, "id" | "url">): string {
  const base = new URL(serverBase || "/", location.href);
  const path = boardPath(`/p/${encodeURIComponent(card.id)}`, card.url ? cardBoard(card) : board);
  return base.origin + base.pathname.replace(/\/+$/, "") + path;
}
