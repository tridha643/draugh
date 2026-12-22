// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ACTIVITY_KEY = "draugh.page-activity";
let sent: Record<string, unknown>[] = [];
let removeListeners = (): void => undefined;

async function openPage(): Promise<Record<string, unknown> | undefined> {
  removeListeners();
  vi.resetModules();
  sent = [];
  const { startBrowserLog } = await import("./browserLog");
  const onWindow = vi.spyOn(window, "addEventListener");
  const onDocument = vi.spyOn(document, "addEventListener");
  startBrowserLog();
  const windowCalls = [...onWindow.mock.calls];
  const documentCalls = [...onDocument.mock.calls];
  vi.restoreAllMocks();
  removeListeners = () => {
    for (const call of windowCalls) window.removeEventListener(...call);
    for (const call of documentCalls) document.removeEventListener(...call);
  };
  return sent[0];
}

const press = () => window.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", clientX: 200, clientY: 142 }));
const close = () => {
  window.dispatchEvent(new Event("pagehide"));
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response();
  });
});
afterEach(() => {
  removeListeners();
  vi.unstubAllGlobals();
});

it("reports a page the browser killed mid-drag when the tab opens again", async () => {
  expect(await openPage()).toMatchObject({ event: "opened", board: "main" });
  press();
  expect(await openPage()).toMatchObject({ previousPage: { doing: "touch from 200,142", killedByBrowser: true, secondsAgo: 0 } });
});

it("reports how far the Board was zoomed out and how many live pages it held", async () => {
  document.body.innerHTML = '<div class="world" style="transform: translate(3px, 4px) scale(0.125)"><div class="card"><iframe class="artifact-frame"></iframe></div><div class="card"></div></div>';
  await openPage();
  press();
  document.body.replaceChildren();
  expect(await openPage()).toMatchObject({ page: { zoom: 1 }, previousPage: { zoom: 0.125, cards: 2, livePages: 1 } });
});

it("reports a page that closed normally as closed, even mid-drag", async () => {
  await openPage();
  press();
  close();
  expect(await openPage()).toMatchObject({ previousPage: { doing: "touch from 200,142", killedByBrowser: false } });
});

it("counts a page brought back with the Back button as open again", async () => {
  await openPage();
  close();
  window.dispatchEvent(new Event("pageshow"));
  expect(JSON.parse(sessionStorage.getItem(ACTIVITY_KEY)!)).toMatchObject({ killedByBrowser: true });
});

it("logs a repeated error once", async () => {
  await openPage();
  const crash = () => window.dispatchEvent(new ErrorEvent("error", { error: new TypeError("no camera"), message: "no camera" }));
  crash();
  crash();
  expect(sent.slice(1)).toEqual([expect.objectContaining({ event: "error", message: "TypeError: no camera" })]);
});

it("still opens the Board when the browser can't send or store anything", async () => {
  vi.stubGlobal("fetch", undefined);
  vi.stubGlobal("sessionStorage", undefined);
  await expect(openPage()).resolves.toBeUndefined();
});
