import type { Palette } from "../../src/domain/board-values";

export interface Route {
  readonly boardId: string | null;
}

export type LiveTransport = "sse" | "ws";

export interface HostRouter {
  get(): Route;
  navigate(to: Route, opts?: { readonly replace?: boolean }): void;
  subscribe(cb: (route: Route) => void): () => void;
}

export const THEME_TOKEN_NAMES = ["--ground", "--surface", "--ink", "--soft", "--faint", "--rule", "--accent"] as const;
export type ThemeTokenName = (typeof THEME_TOKEN_NAMES)[number];
export type ThemeTokens = Readonly<Record<ThemeTokenName, string>>;

export interface DraughHost {
  readonly baseUrl?: string;
  readonly sandboxOrigin?: string;
  readonly router?: HostRouter;
  readonly readonly?: boolean;
  readonly hideBrand?: boolean;
  readonly liveTransport?: LiveTransport;
  onThemeChange?(tokens: ThemeTokens, meta: { readonly palette: Palette }): void;
  onReady?(): void;
}

interface Engine {
  readonly host: DraughHost;
  readonly root: HTMLElement | null;
  readonly portal: HTMLElement | null;
  ready: boolean;
}

declare global {
  interface Window {
    __DRAUGH_BASE_PATH__?: string;
    __DRAUGH_SANDBOX_ORIGIN__?: string;
    __DRAUGH_LIVE_TRANSPORT__?: LiveTransport;
  }
}

const env = import.meta.env as Record<string, string | undefined>;

let engine: Engine = { host: {}, root: null, portal: null, ready: false };

export function setEngine(host: DraughHost, root: HTMLElement | null, portal: HTMLElement | null = null): void {
  engine = { host, root, portal, ready: false };
}

export function resetEngine(): void {
  engine = { host: {}, root: null, portal: null, ready: false };
}

export const portalTarget = (): HTMLElement => engine.portal ?? document.body;

export const hasOpenDialog = (): boolean => portalTarget().querySelector("dialog[open]") !== null;

export function notifyReady(): void {
  if (engine.ready) return;
  engine.ready = true;
  engine.host.onReady?.();
}

// why: Safari tints its bars, and a Home Screen app its status bar, from this tag. An embedded Board leaves the host page's alone.
function syncThemeColor(): void {
  const tag = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const ground = readThemeTokens(document.documentElement)["--ground"];
  if (tag && ground) tag.content = ground;
  // why: WebKit can run this before the stylesheet arrives.
  else if (document.readyState !== "complete") window.addEventListener("load", syncThemeColor, { once: true });
}

export function applyPalette(palette: Palette): void {
  const target = paletteTarget();
  target.dataset.palette = palette;
  if (!engine.root) syncThemeColor();
  engine.host.onThemeChange?.(readThemeTokens(target), { palette });
}

export const activeHost = (): DraughHost => engine.host;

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

export function defaultLiveTransport(): LiveTransport {
  if (engine.host.liveTransport) return engine.host.liveTransport;
  if (env.VITE_DESK_LIVE_TRANSPORT === "ws") return "ws";
  if (typeof window !== "undefined" && window.__DRAUGH_LIVE_TRANSPORT__ === "ws") return "ws";
  return "sse";
}

export const paletteTarget = (): HTMLElement => engine.root ?? document.documentElement;

export function apiBase(): string {
  const configured = engine.host.baseUrl ?? env.VITE_DESK_API;
  if (configured !== undefined) return configured.replace(/\/+$/, "");
  return typeof window === "undefined" ? "" : (window.__DRAUGH_BASE_PATH__ ?? "");
}

export function websocketUrl(path: string): string {
  const url = new URL(`${apiBase()}${path}`, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function readThemeTokens(el: Element): ThemeTokens {
  const style = getComputedStyle(el);
  return Object.fromEntries(THEME_TOKEN_NAMES.map((name) => [name, style.getPropertyValue(name).trim()])) as ThemeTokens;
}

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
