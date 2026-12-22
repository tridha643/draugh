import { apiBase } from "./host";

const ACTIVITY_KEY = "draugh.page-activity";
const REPEAT_NOTE_MS = 1000;
const MAX_ERRORS = 20;
const MAX_TEXT = 2000;

let doing = "idle";
let notedAt = 0;
let closing = false;

const liveZoom = (): number =>
  Number(/scale\(([\d.]+)/.exec(document.querySelector<HTMLElement>(".world")?.style.transform ?? "")?.[1] ?? 1);

const pageState = () => ({
  doing,
  cards: document.querySelectorAll(".card").length,
  livePages: document.querySelectorAll(".artifact-frame").length,
  zoom: liveZoom(),
  build: new URL(import.meta.url).pathname.split("/").at(-1) ?? "",
});

// why: every failure lands in the promise, because logging must never stop the Board from opening.
async function send(entry: object): Promise<void> {
  await fetch(`${apiBase()}/v1/browser-log`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(entry),
    keepalive: true,
  });
}

export function logToServer(event: "opened" | "error" | "stale-build", details: object = {}): void {
  const entry = {
    event,
    board: new URLSearchParams(location.search).get("board") ?? "main",
    screen: `${innerWidth}x${innerHeight}@${devicePixelRatio}`,
    page: pageState(),
    ...details,
  };
  void send(entry).catch(() => undefined);
}

function saveActivity(killedByBrowser: boolean): void {
  try {
    sessionStorage.setItem(ACTIVITY_KEY, JSON.stringify({ ...pageState(), killedByBrowser, at: Date.now() }));
  } catch {
    return;
  }
}

function note(next: string): void {
  // why: a closing page still reports being hidden, which would make it look killed.
  if (closing) return;
  if (next === doing && Date.now() - notedAt < REPEAT_NOTE_MS) return;
  doing = next;
  notedAt = Date.now();
  // why: only a page that ends normally gets to correct this, so it stays true when the browser kills the page.
  saveActivity(true);
}

function readPreviousPage(): object {
  try {
    const saved = sessionStorage.getItem(ACTIVITY_KEY);
    if (saved === null) return {};
    const { at, ...page } = JSON.parse(saved);
    return { previousPage: { ...page, secondsAgo: Math.round((Date.now() - at) / 1000) } };
  } catch {
    return {};
  }
}

function logErrors(): void {
  const seen = new Set<string>();
  const log = (error: unknown, fallback: string): void => {
    const message = (error instanceof Error ? `${error.name}: ${error.message}` : fallback).slice(0, MAX_TEXT);
    if (seen.has(message) || seen.size >= MAX_ERRORS) return;
    seen.add(message);
    const stack = error instanceof Error ? error.stack?.slice(0, MAX_TEXT) : undefined;
    logToServer("error", { message, stack });
  };
  window.addEventListener("error", (event) => log(event.error, event.message));
  window.addEventListener("unhandledrejection", (event) => log(event.reason, String(event.reason)));
}

export function startBrowserLog(): void {
  logErrors();
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  logToServer("opened", { navigation: navigation?.type, ...readPreviousPage() });
  note("idle");
  const listen = { capture: true, passive: true };
  window.addEventListener("pointerdown", (event) => note(`${event.pointerType} from ${Math.round(event.clientX)},${Math.round(event.clientY)}`), listen);
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => note("idle"), listen);
  window.addEventListener("wheel", () => note("scrolling"), listen);
  document.addEventListener("visibilitychange", () => note(document.hidden ? "in the background" : "idle"));
  window.addEventListener("pagehide", () => {
    closing = true;
    saveActivity(false);
  });
  window.addEventListener("pageshow", () => {
    closing = false;
    notedAt = 0;
    note("idle");
  });
}
