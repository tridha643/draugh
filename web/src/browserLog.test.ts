// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { startBrowserLog } from "./browserLog";

const press = (type: string) =>
  window.dispatchEvent(new PointerEvent(type, { pointerType: "touch", clientX: 200, clientY: 142 }));

it("tells a page the browser killed mid-drag from one that closed normally, and logs each error once", () => {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response();
  });

  startBrowserLog();
  expect(sent[0]).toMatchObject({ event: "opened", board: "main" });
  expect(sent[0]).not.toHaveProperty("previousPage");

  press("pointerdown");
  const killedMidDrag = sessionStorage.getItem("draugh.page-activity")!;
  window.dispatchEvent(new Event("pagehide"));
  document.dispatchEvent(new Event("visibilitychange"));
  startBrowserLog();
  expect(sent[1]).toMatchObject({ previousPage: { doing: "touch from 200,142", killedByBrowser: false } });

  sessionStorage.setItem("draugh.page-activity", killedMidDrag);
  sent.length = 0;
  startBrowserLog();
  expect(sent[0]).toMatchObject({ previousPage: { doing: "touch from 200,142", killedByBrowser: true, secondsAgo: 0 } });

  sent.length = 0;
  sessionStorage.clear();
  const crash = new ErrorEvent("error", { error: new TypeError("no camera"), message: "no camera" });
  window.dispatchEvent(crash);
  const reports = sent.length;
  window.dispatchEvent(crash);
  expect(sent[0]).toMatchObject({ event: "error", message: "TypeError: no camera" });
  expect(sent).toHaveLength(reports);
});
