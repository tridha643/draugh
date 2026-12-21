// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/deskClient";
import type { Card } from "../types";
import { ArtifactCard, cardScrollState } from "./ArtifactCard";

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
