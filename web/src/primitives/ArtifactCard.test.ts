// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";
import { ArtifactCard } from "./ArtifactCard";
import { cardScrollState, resolveCardAnchor, watchCardAnchors } from "./liveCardFrames";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PLAN: Card = { id: "plan", kind: "html", title: "Plan", rev: 1, order: 0, srcdoc: "<p>x</p>", frame: { x: 0, y: 0, w: 640, h: 300, heightMode: "auto" } };
const noop = (): void => undefined;

const onContentHeight = vi.fn();
const onPicked = vi.fn();
function renderCard(client: DeskClient, id: string, rev: number) {
  return createElement(ArtifactCard, {
    key: client.board + "/" + id,
    card: { ...PLAN, id, rev },
    rank: 0,
    selected: false,
    engaged: false,
    inspecting: false,
    client,
    onExpand: noop,
    onInspect: noop,
    onPicked,
    onFork: noop,
    onEscape: noop,
    onPrompt: noop,
    onNotify: noop,
    onApplied: noop,
    onContentHeight,
  });
}

function open(boardId: string, rev = 1, client = new DeskClient("", boardId)) {
  flushSync(() => root.render(renderCard(client, "plan", rev)));
}

it("routes messages only to the sending frame and ignores foreign origins and removed frames", () => {
  const client = new DeskClient("", "routing");
  const first = renderCard(client, "first", 1);
  flushSync(() => root.render([first, renderCard(client, "second", 1)]));
  const source = host.querySelectorAll("iframe")[1]!.contentWindow;
  const send = (origin: string) => flushSync(() => window.dispatchEvent(new MessageEvent("message", {
    source, origin, data: { type: "desk:scroll-state", top: 80, max: 150 },
  })));
  send("https://unrelated.example");
  expect(cardScrollState("second")).toEqual({ top: 0, max: 0 });
  send("null");
  expect(cardScrollState("second")).toEqual({ top: 80, max: 150 });
  expect(cardScrollState("first")).toEqual({ top: 0, max: 0 });
  flushSync(() => root.render([first]));
  send("null");
  expect(cardScrollState("second")).toBeUndefined();
});

function bridge(data: unknown) {
  const source = host.querySelector("iframe")!.contentWindow;
  flushSync(() => window.dispatchEvent(new MessageEvent("message", { data, source, origin: "null" })));
}

it("keeps a measured height for that card on that Board only", () => {
  open("left");
  bridge({ type: "desk:height", height: 1200 });
  expect(onContentHeight).toHaveBeenCalledWith("plan", 1200);
  onContentHeight.mockClear();
  open("right");
  expect(onContentHeight).not.toHaveBeenCalled();
  open("left");
  expect(onContentHeight).toHaveBeenCalledWith("plan", 1200);
});

it("restores once across consecutive revisions and accepts the new document's shorter range", () => {
  open("scroll");
  const frame = host.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const load = () => frame.dispatchEvent(new Event("load"));
  const scrolls = () => post.mock.calls.filter(([msg]) => msg.type === "desk:scroll");
  load();
  expect(scrolls()).toEqual([]);
  bridge({ type: "desk:scroll-state", top: 150, max: 300 });
  open("scroll", 2);
  bridge({ type: "desk:scroll-state", top: 0, max: 100 });
  open("scroll", 3);
  load();
  expect(cardScrollState("plan")).toEqual({ top: 100, max: 100 });
  bridge({ type: "desk:scroll-state", top: 75, max: 75 });
  load();
  expect(scrolls()).toEqual([[{ type: "desk:scroll", dy: 150 }, "*"]]);
  expect(cardScrollState("plan")).toEqual({ top: 75, max: 75 });
});

it("sends the palette and watched anchors again once its document loads, since a loading document misses them", () => {
  open("reload");
  const frame = host.querySelector("iframe")!;
  const anchors = [{ key: "h2", selector: "h2", textSnippet: "Plan" }];
  watchCardAnchors("plan", anchors);
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  frame.dispatchEvent(new Event("load"));
  expect(post.mock.calls).toEqual([
    [{ type: "desk:palette", palette: expect.any(String) }, "*"],
    [{ type: "desk:watch-anchors", anchors }, "*"],
  ]);
});

it("keeps the live pick revision without props and uses only the history revision for a preview", async () => {
  const client = new DeskClient("", "pick");
  client.online = true;
  vi.stubGlobal("fetch", async () => Response.json({ revisions: [
    { label: "v4", rev: 4, sha: "aaaaaaaa" },
    { label: "v3", rev: 3, sha: "bbbbbbbb" },
    { label: "older", sha: "cccccccc" },
  ] }));
  open("pick", 4, client);
  const frame = host.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const pick = () => {
    frame.dispatchEvent(new Event("load"));
    bridge({ type: "desk:element-picked", selector: "h1" });
    return onPicked.mock.lastCall?.[1].element.view;
  };
  const preview = async (index: number) => {
    bridge({ type: "desk:scroll-state", top: 50, max: 300 });
    flushSync(() => host.querySelector<HTMLButtonElement>(".card-rev--btn")!.click());
    await vi.waitFor(() => expect(host.querySelectorAll('[role="menuitemradio"]')).toHaveLength(3));
    flushSync(() => host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[index]!.click());
    expect(cardScrollState("plan")?.top).toBe(0);
  };
  expect(pick()).toEqual({ rev: 4, props: {} });
  bridge({ type: "desk:props-ready", declaration: JSON.stringify({ controls: [{ key: "flag", type: "toggle", label: "Show", default: true }] }) });
  expect(pick()).toEqual({ rev: 4, props: { flag: true } });
  await preview(1);
  expect(pick()).toEqual({ rev: 3, props: {} });
  await preview(2);
  expect(pick()).toBeUndefined();
  bridge({ type: "desk:scroll-state", top: 120, max: 300 });
  open("pick", 5, client);
  bridge({ type: "desk:element-picked", selector: "h2" });
  expect(onPicked.mock.lastCall?.[1].element).toMatchObject({ selector: "h2" });
  expect(onPicked.mock.lastCall?.[1].element.view).toBeUndefined();
  expect(pick()).toEqual({ rev: 5, props: {} });
  expect(cardScrollState("plan")?.top).toBe(0);
  expect(post.mock.calls.some(([msg]) => msg.type === "desk:scroll")).toBe(false);
});

it("hands each bridge message from its own frame to the matching card callback", async () => {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  flushSync(() => root.render(createElement(ArtifactCard, {
    card: { ...PLAN, id: "kinds" },
    rank: 0,
    selected: false,
    engaged: false,
    inspecting: true,
    client: new DeskClient("", "kinds"),
    onExpand: noop,
    onInspect: record("inspect"),
    onPicked: record("picked"),
    onFork: noop,
    onEscape: record("escape"),
    onPrompt: record("prompt"),
    onNotify: noop,
    onApplied: noop,
    onContentHeight: record("height"),
    onAnchorLayout: record("layout"),
  })));
  const frame = host.querySelector("iframe")!;
  const send = (data: unknown, origin = "null") => flushSync(() => window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow, origin })));
  const rects = { a: { x: 1, y: 2, w: 3, h: 4 } };
  send({ type: "desk:escape" }, "https://unrelated.example");
  send({ type: "desk:unknown" });
  send(null);
  expect(calls).toEqual([]);
  expect(frame.hasAttribute("data-loading")).toBe(true);
  send({ type: "desk:anchor-rects", scrollTop: 5, rects });
  send({ type: "desk:inspect-cancel" });
  send({ type: "desk:escape" });
  send({ type: "desk:send-prompt", text: "Ship it" });
  send({ type: "desk:element-picked", selector: "h1" });
  send({ type: "desk:height", height: 420 });
  expect(calls.map(([name]) => name)).toEqual(["layout", "inspect", "escape", "prompt", "picked", "height"]);
  expect(calls.slice(0, 4)).toEqual([["layout", "kinds", { scrollTop: 5, rects }], ["inspect", null], ["escape", "kinds"], ["prompt", "kinds", "Ship it"]]);
  expect(frame.hasAttribute("data-loading")).toBe(false);

  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const resolved = resolveCardAnchor("kinds", { x: 1, y: 2 }, 1000);
  const requestId = post.mock.calls[0]?.[0].requestId;
  const reply = { type: "desk:anchor-resolved", requestId, selector: "h2", rect: { x: 0, y: 0, w: 1, h: 1 }, scrollTop: 3 };
  send(reply, "https://unrelated.example");
  send(reply);
  send(reply);
  await expect(resolved).resolves.toMatchObject({ kind: "anchor-resolved", requestId, selector: "h2" });
});

it("swaps the live page for a downloaded snapshot and back without a blank Card", () => {
  const card = (asSnapshot: boolean, extra: object = {}) =>
    flushSync(() => root.render(createElement(ArtifactCard, {
      ...renderCard(new DeskClient("", "snap"), "snap", 1).props,
      card: { ...PLAN, id: "snap", srcdoc: undefined },
      snapshot: { palette: "night", scale: 0.5 },
      asSnapshot,
      ...extra,
    })));
  const picture = () => host.querySelector<HTMLImageElement>(".card-png");
  const page = () => host.querySelector("iframe");

  card(true);
  expect(page()).toBeNull();
  expect(picture()?.style.visibility).toBe("visible");
  expect(picture()?.getAttribute("src")).toContain("palette=night&scale=0.5");

  card(false);
  expect(picture()?.style.visibility).toBe("visible");
  flushSync(() => page()!.dispatchEvent(new Event("load")));
  expect(picture()?.style.visibility).toBe("hidden");

  card(true);
  expect(page()).toBeNull();
  expect(picture()?.style.visibility).toBe("visible");
  card(false);
  expect(picture()?.style.visibility).toBe("visible");

  card(true, { inspecting: true });
  expect(page()).not.toBeNull();
  card(true);
  flushSync(() => picture()!.dispatchEvent(new Event("error")));
  expect(picture()).toBeNull();
  expect(page()).not.toBeNull();
});
