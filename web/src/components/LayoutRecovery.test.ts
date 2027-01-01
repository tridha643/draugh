// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import { LayoutRecovery } from "./LayoutRecovery";

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

function mount(seq: number) {
  const client = new DeskClient();
  const old = new DeskClient();
  old.layout.open("", "main", "tri@mac", 2);
  old.layout.frame("hero", 3, undefined, Promise.resolve(null));
  client.online = true;
  client.layout.open("", "main", "tri@mac", seq);
  const record = client.layout.snapshot();
  if (!record || typeof record === "string") throw new Error("Missing layout");
  const refreshed = Promise.withResolvers<void>();
  const refresh = vi.fn(async () => refreshed.resolve());
  root = createRoot(host);
  flushSync(() => root.render(createElement(LayoutRecovery, { client, record, seq, refresh, notify: vi.fn() })));
  const button = (text: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === text);
  return { button, record, refresh, refreshed: refreshed.promise };
}

afterEach(() => {
  root.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("only offers copy and confirmed discard when the Board has moved on", async () => {
  const { button, record } = mount(3);
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(button("Retry")).toBeUndefined();
  expect(host.textContent).toContain("Board changed");
  button("Copy layout")!.click();
  expect(writeText).toHaveBeenCalledWith(record.raw);
  vi.stubGlobal("confirm", vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
  button("Discard")!.click();
  expect(sessionStorage.getItem(record.key)).toBe(record.raw);
  button("Discard")!.click();
  expect(sessionStorage.getItem(record.key)).toBeNull();
});

it("waits for an explicit retry and refreshes after the server accepts it", async () => {
  const fetch = vi.fn(async () => Response.json({ seq: 3 }));
  vi.stubGlobal("fetch", fetch);
  const { button, record, refresh, refreshed } = mount(2);
  expect(fetch).not.toHaveBeenCalled();
  button("Retry")!.click();
  await refreshed;
  expect(refresh).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem(record.key)).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});

it("asks for a reload without offering the previous account’s layout", () => {
  root = createRoot(host);
  flushSync(() => root.render(createElement(LayoutRecovery, {
    client: new DeskClient(), record: "account-changed", seq: 5, refresh: vi.fn(), notify: vi.fn(),
  })));
  expect(host.textContent).toContain("signed in as someone else");
  expect([...host.querySelectorAll("button")].map((el) => el.textContent)).toEqual(["Reload"]);
});
