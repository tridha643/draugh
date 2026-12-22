// Host seam for the embeddable engine. The self-hosted page runs on the default host (History API routing,
// same-origin API); `mountViewer` swaps in a host from T3 Code, an IDE webview, or a hosted cloud shell.
import type { Palette } from "../../src/domain/board-values";

/** What the engine renders: one board, or `null` for "whatever the engine picks" (last open, then `main`). */
export interface Route {
  readonly boardId: string | null;
}

export type LiveTransport = "sse" | "ws";

export interface HostRouter {
  /** The route the engine should render. */
  get(): Route;
  /** The engine switched boards; the host records it (URL, history, its own state). */
  navigate(to: Route, opts?: { readonly replace?: boolean }): void;
  /** Host-driven route changes (back/forward, a host picker); returns an unsubscribe. */
  subscribe(cb: (route: Route) => void): () => void;
}

/** The coarse palette roles a host mirrors onto its own chrome. */
export const THEME_TOKEN_NAMES = ["--ground", "--surface", "--ink", "--soft", "--faint", "--rule", "--accent"] as const;
export type ThemeTokenName = (typeof THEME_TOKEN_NAMES)[number];
export type ThemeTokens = Readonly<Record<ThemeTokenName, string>>;

export interface DraughHost {
  /** API origin plus base path (`https://desk.example/u/tri`); `""` means same origin. */
  readonly baseUrl?: string;
  /** Origin of the `/s/:id` sandbox server (`https://sandbox.example`); verified on incoming `desk:*` messages. */
  readonly sandboxOrigin?: string;
  readonly router?: HostRouter;
  /** Hide every write affordance (dock, toolbars, sidebar edits) and drop writes client-side. */
  readonly readonly?: boolean;
  /** Omit Draugh's own wordmark when the host brands the surrounding chrome. */
  readonly hideBrand?: boolean;
  /** Live updates over `GET /v1/stream` (SSE, default) or the `/v1/ws` WebSocket. */
  readonly liveTransport?: LiveTransport;
  /** Called with the resolved palette on mount and on every palette switch. */
  onThemeChange?(tokens: ThemeTokens, meta: { readonly palette: Palette }): void;
  /** Called once, after the first board load settles (live or fallback). */
  onReady?(): void;
}

interface Engine {
  readonly host: DraughHost;
  /** The shadow host in an embed; the document element on the self-hosted page. */
  readonly root: HTMLElement | null;
  /** Where modals portal to: the engine root inside the shadow tree, else `document.body`. */
  readonly portal: HTMLElement | null;
  /** `onReady` fires once per engine, even though switching boards remounts the canvas. */
  ready: boolean;
}

declare global {
  interface Window {
    /** Injected by the server into `index.html` when Draugh is mounted below the origin root. */
    __DRAUGH_BASE_PATH__?: string;
    /** Injected by single-origin hosts (e.g. Cloudflare Workers) so `/s/:id` uses the page origin. */
    __DRAUGH_SANDBOX_ORIGIN__?: string;
    /** Injected by hosts whose live edge prefers WebSockets (e.g. hibernatable Durable Objects). */
    __DRAUGH_LIVE_TRANSPORT__?: LiveTransport;
  }
}

const env = import.meta.env as Record<string, string | undefined>;

let engine: Engine = { host: {}, root: null, portal: null, ready: false };

/** Point the engine at a host, its shadow host element, and the in-shadow portal root before rendering. */
export function setEngine(host: DraughHost, root: HTMLElement | null, portal: HTMLElement | null = null): void {
  engine = { host, root, portal, ready: false };
}

export function resetEngine(): void {
  engine = { host: {}, root: null, portal: null, ready: false };
}

export const portalTarget = (): HTMLElement => engine.portal ?? document.body;

/** The first board load settled: tell the host once. */
export function notifyReady(): void {
  if (engine.ready) return;
  engine.ready = true;
  engine.host.onReady?.();
}

/** Applies a palette to the theme root and reports the resolved tokens to the host. */
export function applyPalette(palette: Palette): void {
  const target = paletteTarget();
  target.dataset.palette = palette;
  engine.host.onThemeChange?.(readThemeTokens(target), { palette });
}

export const activeHost = (): DraughHost => engine.host;

/** Normalized `http:`/`https:` sandbox origin configured by the embed host or server runtime, or `undefined`. */
export function hostSandboxOrigin(): string | undefined {
  const raw = (
    engine.host.sandboxOrigin ??
    (typeof window !== "undefined" ? window.__DRAUGH_SANDBOX_ORIGIN__ : undefined)
  )?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Live transport from the embed host, build env (`VITE_DESK_LIVE_TRANSPORT`), or server-injected global. */
export function defaultLiveTransport(): LiveTransport {
  if (engine.host.liveTransport) return engine.host.liveTransport;
  if (env.VITE_DESK_LIVE_TRANSPORT === "ws") return "ws";
  if (typeof window !== "undefined" && window.__DRAUGH_LIVE_TRANSPORT__ === "ws") return "ws";
  return "sse";
}

/** The element whose `data-palette` drives the theme: the shadow host in an embed, else `<html>`. */
export const paletteTarget = (): HTMLElement => engine.root ?? document.documentElement;

/** Host `baseUrl`, else `VITE_DESK_API`, else the server-injected base path, else same origin. */
export function apiBase(): string {
  const configured = engine.host.baseUrl ?? env.VITE_DESK_API;
  if (configured !== undefined) return configured.replace(/\/+$/, "");
  return typeof window === "undefined" ? "" : (window.__DRAUGH_BASE_PATH__ ?? "");
}

/** `ws:`/`wss:` URL for an API path, resolved against the page when the base is same-origin or relative. */
export function websocketUrl(path: string): string {
  const url = new URL(`${apiBase()}${path}`, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/** Reads the palette tokens off the theme root so a host can mirror them without crossing the shadow boundary. */
export function readThemeTokens(el: Element): ThemeTokens {
  const style = getComputedStyle(el);
  return Object.fromEntries(THEME_TOKEN_NAMES.map((name) => [name, style.getPropertyValue(name).trim()])) as ThemeTokens;
}

/** The self-hosted router: `?board=` in the location, with one history entry per board opened. */
export function createDefaultRouter(): HostRouter {
  return {
    get: () => ({ boardId: new URLSearchParams(location.search).get("board") }),
    navigate: ({ boardId }, opts) => {
      const params = new URLSearchParams(location.search);
      if (boardId === null || boardId === "main") params.delete("board");
      else params.set("board", boardId);
      const search = params.toString();
      const url = `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
      if (opts?.replace) history.replaceState(history.state, "", url);
      else history.pushState(history.state, "", url);
    },
    subscribe: (cb) => {
      const onPop = (): void => cb({ boardId: new URLSearchParams(location.search).get("board") });
      window.addEventListener("popstate", onPop);
      return () => window.removeEventListener("popstate", onPop);
    },
  };
}
