// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";
import { ShareMenu } from "./CardMenus";

const card: Card = {
  id: "plan", title: "Plan", rev: 3, kind: "html", order: 0,
  frame: { x: 0, y: 0, w: 480, h: 300 },
  url: "https://sandbox.test/s/plan?rt=temporary&board=side&palette=night&rev=abc1234",
};

it("copies a clean latest link even when previewing a signed older revision", async () => {
  const client = new DeskClient("https://me:secret@desk.test/u/tri/?key=private#local");
  const host = document.createElement("div");
  const root = createRoot(host);
  const getShareUrl = vi.fn(() => card.url!);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const notified = Promise.withResolvers<void>();
  const onNotify = vi.fn(() => notified.resolve());
  try {
    flushSync(() => root.render(createElement(ShareMenu, { card, client, getShareUrl, png: true, onNotify })));
    flushSync(() => host.querySelector("button")!.click());
    const item = [...host.querySelectorAll("button")].find(el => el.textContent === "Copy link to latest");
    flushSync(() => item!.click());
    expect(write).toHaveBeenCalledWith("https://desk.test/u/tri/p/plan?board=side");
    expect(getShareUrl).not.toHaveBeenCalled();
    await notified.promise;
    expect(onNotify).toHaveBeenCalledWith("Copied link to latest");
    expect(host.querySelector('[role="menu"]')).toBeNull();
  } finally {
    write.mockRestore();
    flushSync(() => root.unmount());
  }
});

it("resolves main and mounted board paths without inheriting the current page query", () => {
  window.history.replaceState({}, "", "/?key=secret#local");
  expect(new DeskClient().cardPermalink({ id: "plan" })).toBe(location.origin + "/p/plan");
  expect(new DeskClient("/team", "side").cardPermalink({ id: "plan" })).toBe(location.origin + "/team/p/plan?board=side");
});
