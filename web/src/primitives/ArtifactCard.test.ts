// @vitest-environment happy-dom
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskClient } from "../engine/server-sync/deskClient";
import type { Card } from "../types";
import { ArtifactCard } from "./ArtifactCard";
import { cardScrollState, noteView, propsDrafts, resolveCardAnchor, scrollCard, watchCardAnchors } from "./liveCardFrames";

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
function renderCard(client: DeskClient, id: string, rev: number, inspecting = false) {
  return createElement(ArtifactCard, {
    key: client.board + "/" + id,
    card: { ...PLAN, id, rev },
    rank: 0,
    selected: false,
    engaged: false,
    inspecting,
    client,
    onExpand: noop,
    onInspect: noop,
    onPicked,
    onMark: noop,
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
    [{ type: "desk:board-input", on: true }, "*"],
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
  flushSync(() => root.render(renderCard(client, "plan", 4, true)));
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
  flushSync(() => root.render(renderCard(client, "plan", 5, true)));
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
    onMark: noop,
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

it("lets only the Card being inspected cancel the inspection", () => {
  const onInspect = vi.fn();
  const show = (inspecting: boolean) => flushSync(() => root.render(createElement(ArtifactCard, { ...renderCard(new DeskClient("", "cancel"), "plan", 1).props, inspecting, onInspect })));
  show(false);
  bridge({ type: "desk:inspect-cancel" });
  expect(onInspect).not.toHaveBeenCalled();
  show(true);
  bridge({ type: "desk:inspect-cancel" });
  expect(onInspect).toHaveBeenCalledExactlyOnceWith(null);
});

describe("Card pictures in Safari", () => {
  const client = new DeskClient("", "snap");
  const view = { palette: "night", zoomedOut: false, scale: 2, idleScale: 0.5 } as const;
  const far = { ...view, zoomedOut: true, scale: 0.3, idleScale: 0.3 } as const;
  const base: Card = { ...PLAN, id: "snap", srcdoc: undefined, url: "http://desk.test/s/snap?rt=old" };
  const show = (extra: Partial<ComponentProps<typeof ArtifactCard>> = {}) =>
    flushSync(() => root.render(createElement(ArtifactCard, { ...renderCard(client, "snap", 1).props, card: base, snapshots: view, ...extra })));
  const picture = () => host.querySelector<HTMLImageElement>(".card-png");
  const src = () => picture()?.getAttribute("src");
  const page = () => host.querySelector("iframe");
  const shown = () => picture()?.style.visibility === "visible";
  const pictureEvent = (type: "load" | "error") => flushSync(() => picture()!.dispatchEvent(new Event(type)));
  const answer = (data: object = { type: "desk:height", height: 200 }) => bridge(data);
  const wait = (ms: number) => flushSync(() => vi.advanceTimersByTime(ms));
  const posted = () => {
    const calls = vi.spyOn(page()!.contentWindow!, "postMessage").mock.calls;
    return (type: string) => calls.map(([msg]) => msg).filter((msg) => msg.type === type);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("GestureEvent", class {});
  });
  afterEach(() => void vi.useRealTimers());

  it("covers the page until it answers, so an error page or a blank one never shows", () => {
    show({ snapshots: far });
    expect([page(), shown()]).toEqual([null, true]);
    expect(src()).toContain("palette=night&scale=0.3&size=640x300");

    show();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    expect(shown()).toBe(true);
    answer();
    expect(shown()).toBe(false);
    expect(src()).toContain("scale=0.5");

    show({ hydrated: false });
    expect([page(), shown()]).toEqual([null, true]);
    show();
    expect(shown()).toBe(true);
  });

  it("asks once for a fresh address when the page never answers, then loads it", () => {
    const onApplied = vi.fn();
    show({ onApplied });
    const load = () => flushSync(() => page()!.dispatchEvent(new Event("load")));
    load();
    wait(1_499);
    expect(onApplied).not.toHaveBeenCalled();
    wait(1);
    expect(onApplied).toHaveBeenCalledOnce();
    show({ onApplied, card: { ...base, url: "http://desk.test/s/snap?rt=new" } });
    expect(page()!.src).toContain("rt=new");
    load();
    wait(5_000);
    expect(onApplied).toHaveBeenCalledOnce();
  });

  it("never refreshes the Board for a local page, which has no address", () => {
    const onApplied = vi.fn();
    show({ onApplied, card: { ...base, url: undefined, srcdoc: "<p>Local</p>" } });
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    wait(5_000);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("asks for a fresh address again when an older page never answers", () => {
    const onApplied = vi.fn();
    show({ onApplied });
    answer();
    show({ onApplied, card: { ...base, rev: 2 } });
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    wait(1_500);
    expect(onApplied).toHaveBeenCalledOnce();
  });

  it("leaves a page alone once it has answered, however late", () => {
    const onApplied = vi.fn();
    show({ onApplied });
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    wait(1_500);
    answer();
    show({ onApplied, card: { ...base, url: "http://desk.test/s/snap?rt=new" } });
    expect(page()!.src).toContain("rt=old");
    show({ onApplied, hydrated: false });
    show({ onApplied });
    answer();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    wait(5_000);
    expect(onApplied).toHaveBeenCalledOnce();
  });

  it("keeps trying a picture that failed, and says so while there is nothing to show", () => {
    show({ snapshots: far, hydrated: false });
    expect(host.textContent).not.toContain("Preview unavailable");
    pictureEvent("error");
    expect([shown(), page()]).toEqual([false, null]);
    expect(host.textContent).toContain("Preview unavailable");
    expect(src()).not.toContain("attempt");
    show({ snapshots: far });
    expect(page()).not.toBeNull();
    expect(host.textContent).not.toContain("Preview unavailable");
    wait(3_000);
    expect(src()).toContain("attempt=1");
    pictureEvent("error");
    wait(9_999);
    expect(src()).toContain("attempt=1");
    wait(1);
    expect(src()).toContain("attempt=2");
    pictureEvent("load");
    expect([shown(), page()]).toEqual([true, null]);
  });

  it("keeps the live page while the sharp picture fails, without asking for either one again early", () => {
    show();
    answer({ type: "desk:layers", needed: true });
    const sharp = src();
    pictureEvent("error");
    expect([shown(), page() !== null, src()]).toEqual([false, true, sharp]);
    answer();
    expect([shown(), src()]).toEqual([false, sharp]);
    wait(2_999);
    expect(src()).toBe(sharp);
    wait(1);
    expect(src()).toBe(`${sharp}&attempt=1`);
    pictureEvent("load");
    expect([shown(), page()]).toEqual([true, null]);
  });

  it("shows the picture of a page that needs its own layer, until someone uses it", () => {
    show();
    answer({ type: "desk:layers", needed: true });
    expect([shown(), page()]).toEqual([true, null]);
    expect(src()).toContain("scale=2");
    show({ engaged: true });
    expect(page()).not.toBeNull();
    show();
    expect(page()).not.toBeNull();
    show({ snapshots: far, engaged: true });
    expect(page()).toBeNull();
    show();
    expect(page()).toBeNull();
    show({ card: { ...base, rev: 2 } });
    expect(page()).not.toBeNull();
    answer({ type: "desk:layers", needed: false });
    expect(page()).not.toBeNull();
  });

  it("goes live to scroll while it is the only selected Card, then shows its picture again", () => {
    const only = { selected: true, takesWheel: true };
    show();
    answer({ type: "desk:height", height: 900 });
    answer({ type: "desk:layers", needed: true });
    expect(page()).toBeNull();
    show({ selected: true });
    expect(page()).toBeNull();
    show(only);
    expect([shown(), page() !== null]).toEqual([true, true]);
    answer({ type: "desk:layers", needed: true });
    expect([shown(), page() !== null, cardScrollState("snap")]).toEqual([false, true, { top: 0, max: 600 }]);
    show({ ...only, snapshots: far });
    expect(page()).toBeNull();
    show(only);
    expect(page()).not.toBeNull();
    show();
    expect([shown(), page(), cardScrollState("snap")]).toEqual([true, null, undefined]);
  });

  const reopen = (extra: Partial<ComponentProps<typeof ArtifactCard>> = {}) => {
    show();
    answer({ type: "desk:height", height: 900 });
    answer({ type: "desk:layers", needed: true });
    expect(page()).toBeNull();
    show({ selected: true, takesWheel: true, ...extra });
    return posted();
  };
  const load = () => flushSync(() => page()!.dispatchEvent(new Event("load")));

  it.each(["before", "after"])("scrolls a reopened page once, when it first answers %s it has loaded", (order) => {
    const sent = reopen();
    scrollCard("snap", 400);
    scrollCard("snap", 300);
    scrollCard("snap", -100);
    if (order === "after") load();
    expect([sent("desk:scroll"), cardScrollState("snap")]).toEqual([[], { top: 500, max: 600 }]);
    answer({ type: "desk:height", height: 900 });
    expect(sent("desk:scroll")).toEqual([{ type: "desk:scroll", dy: 500 }]);
    if (order === "before") load();
    answer({ type: "desk:height", height: 900 });
    scrollCard("snap", 40);
    expect(sent("desk:scroll").map(({ dy }) => dy)).toEqual([500, 40]);
  });

  it("sends nothing to a reopened page that was scrolled back to its top", () => {
    const sent = reopen();
    scrollCard("snap", 80);
    scrollCard("snap", -80);
    answer({ type: "desk:height", height: 900 });
    expect(sent("desk:scroll")).toEqual([]);
  });

  it("waits for the new revision when one replaces a page that never answered", () => {
    reopen();
    scrollCard("snap", 200);
    show({ selected: true, takesWheel: true, card: { ...base, rev: 2 } });
    const sent = posted();
    answer({ type: "desk:height", height: 900 });
    expect(sent("desk:scroll")).toEqual([]);
    scrollCard("snap", 50);
    load();
    expect(sent("desk:scroll")).toEqual([{ type: "desk:scroll", dy: 250 }]);
  });

  it("closes the page of a selected Card while its 2× snapshot is chosen, so the wheel moves the Board", () => {
    reopen();
    answer({ type: "desk:height", height: 900 });
    flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Show 2× snapshot"]')!.click());
    pictureEvent("load");
    expect([shown(), page(), cardScrollState("snap")]).toEqual([true, null, undefined]);
    flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Show live artifact"]')!.click());
    expect([page() !== null, cardScrollState("snap")]).toEqual([true, { top: 0, max: 600 }]);
  });

  it("keeps the page of a Card someone opened behind its chosen 2× snapshot", () => {
    reopen({ engaged: true });
    show({ selected: true, takesWheel: true });
    flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Show 2× snapshot"]')!.click());
    expect(page()).not.toBeNull();
  });

  it("keeps the picture of a selected Card that has nothing to scroll", () => {
    show();
    answer();
    answer({ type: "desk:layers", needed: true });
    show({ selected: true, takesWheel: true });
    expect([shown(), page()]).toEqual([true, null]);
  });

  it("holds the page still while nobody uses it", () => {
    show();
    const sent = posted();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    show({ engaged: true });
    show({ inspecting: true });
    show();
    expect(sent("desk:still").map((msg) => msg.on)).toEqual([true, false, true]);
  });

  it("leaves pages moving and live outside Safari, even when they need their own layer", () => {
    vi.stubGlobal("GestureEvent", undefined);
    Reflect.deleteProperty(window, "GestureEvent");
    show();
    const sent = posted();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    answer({ type: "desk:layers", needed: true });
    expect([shown(), page() !== null, sent("desk:still")]).toEqual([false, true, []]);
  });

  it("opens the page to inspect it or look at an older revision, and turns inspection on once it has loaded", async () => {
    vi.useRealTimers();
    vi.stubGlobal("fetch", async () => Response.json({ revisions: [{ label: "v2", rev: 2, sha: "aaaaaaaa" }, { label: "v1", rev: 1, sha: "bbbbbbbb" }] }));
    client.online = true;
    const idle = { snapshots: far, hydrated: false, card: { ...base, rev: 2 } };
    show({ ...idle, inspecting: true });
    const sent = posted();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    expect(sent("desk:inspect")).toEqual([{ type: "desk:inspect", enabled: true }]);
    show({ ...idle, inspected: true });
    expect(sent("desk:inspect").at(-1)).toEqual({ type: "desk:inspect", enabled: false, keep: true });
    show(idle);
    expect(page()).toBeNull();
    flushSync(() => host.querySelector<HTMLButtonElement>(".card-rev--btn")!.click());
    await vi.waitFor(() => expect(host.querySelectorAll('[role="menuitemradio"]')).toHaveLength(2));
    flushSync(() => host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[1]!.click());
    expect(page()!.src).toContain("rev=bbbbbbbb");
    expect(picture()).toBeNull();
  });

  it("tries an instance's picture again when its source changes", async () => {
    const instance = { ...base, component: "main" };
    show({ card: instance, mainRev: 1, snapshots: far, engaged: true });
    pictureEvent("error");
    answer({ type: "desk:layers", needed: true });
    expect(page()).not.toBeNull();
    show({ card: instance, mainRev: 2, snapshots: far, engaged: true });
    expect(src()).toContain("main=2");
    await vi.waitFor(() => expect(host.querySelector('[aria-label="Show 2× snapshot"]')).not.toBeNull());
    expect(page()).not.toBeNull();
  });

  it("asks for a new picture once a resize has settled", () => {
    show({ hydrated: false });
    const narrower = (w: number) => show({ hydrated: false, card: { ...base, frame: { ...base.frame, w } } });
    narrower(500.4);
    wait(200);
    narrower(420.4);
    wait(299);
    expect(src()).toContain("size=640x300");
    wait(1);
    expect(src()).toContain("size=420x300");
  });

  it("keeps unsaved props and watched sections while the Card shows its picture", async () => {
    host.className = "app";
    const declaration = JSON.stringify({ controls: [{ key: "on", type: "toggle", label: "On", default: false }] });
    const anchors = [{ key: "h2", selector: "h2", textSnippet: "Plan" }];
    const onAnchorLayout = vi.fn();
    const active = { selected: true, propsRoom: 400, onAnchorLayout };
    show(active);
    watchCardAnchors("snap", anchors);
    answer({ type: "desk:props-ready", declaration });
    const toggle = () => host.querySelector<HTMLInputElement>('input[aria-label="On"]');
    await vi.waitFor(() => expect(toggle()).not.toBeNull());
    flushSync(() => toggle()!.click());
    wait(50);
    show({ ...active, snapshots: far });
    expect(page()).not.toBeNull();
    answer({ type: "desk:layers", needed: true });
    expect(page()).toBeNull();
    expect(onAnchorLayout).toHaveBeenLastCalledWith("snap", null);
    expect(toggle()!.checked).toBe(true);
    show(active);
    const sent = posted();
    flushSync(() => page()!.dispatchEvent(new Event("load")));
    answer({ type: "desk:props-ready", declaration });
    wait(50);
    expect(sent("desk:watch-anchors")).toEqual([{ type: "desk:watch-anchors", anchors }]);
    expect(sent("desk:props").at(-1)?.values).toEqual({ on: true });
    expect(toggle()!.checked).toBe(true);
  });
});

const TOGGLE = { key: "on", type: "toggle", label: "On", default: true };
const resolved = (rev: number, on = true, overrides = {}) => JSON.stringify({
  controls: [TOGGLE], values: { on, ...overrides }, component: { id: "main", title: "Main", rev, values: { on }, overrides },
});
const instance = (client: DeskClient, mainRev: number | undefined, extra: Partial<Card> = {}, inspecting = false) => {
  const { props } = renderCard(client, "copy", extra.rev ?? 1, inspecting);
  flushSync(() => root.render(createElement(ArtifactCard, { ...props, card: { ...props.card, component: "main", ...extra }, mainRev, propsRoom: 300, hydrated: !("srcdoc" in extra) })));
};
const toggle = () => host.querySelector<HTMLInputElement>('[role="switch"]');
const showProps = async (declaration: string, rev = "1") => {
  bridge({ type: "desk:props-ready", declaration, rev });
  await vi.waitFor(() => expect(toggle()).not.toBeNull());
};

it.each([["edited to plain HTML", 2], ["deleted", undefined]])("drops an instance's controls and unsaved values when its source is %s", async (_name, mainRev) => {
  host.className = "app";
  const client = new DeskClient("", "links");
  instance(client, 1);
  await showProps(resolved(1));
  flushSync(() => toggle()!.click());
  await vi.waitFor(() => expect(propsDrafts.get("copy")?.values).toEqual({ on: false }));
  instance(client, mainRev, {}, true);
  expect(toggle()).toBeNull();
  await vi.waitFor(() => expect(propsDrafts.has("copy")).toBe(false));
  bridge({ type: "desk:props-ready", declaration: resolved(1) });
  expect(toggle()).toBeNull();
  host.querySelector("iframe")!.dispatchEvent(new Event("load"));
  bridge({ type: "desk:element-picked", selector: "h1" });
  expect(onPicked.mock.lastCall?.[1].element.view).toEqual({ rev: 1, props: {} });
});

it("shows the edited source's values in place of unsaved ones", async () => {
  host.className = "app";
  const client = new DeskClient("", "edits");
  instance(client, 1);
  await showProps(resolved(1, false));
  flushSync(() => toggle()!.click());
  await vi.waitFor(() => expect(propsDrafts.get("copy")?.values).toEqual({ on: true }));
  instance(client, 2);
  await showProps(resolved(2, false));
  expect(toggle()!.checked).toBe(false);
  await vi.waitFor(() => expect(propsDrafts.has("copy")).toBe(false));
});

it("ignores the controls of an older revision's page that arrive late", async () => {
  host.className = "app";
  const client = new DeskClient("", "late");
  const own = (on: boolean) => resolved(1, false, { on });
  instance(client, 1, { rev: 2 });
  bridge({ type: "desk:props-ready", declaration: resolved(1, false), rev: "1" });
  await showProps(own(true), "2");
  expect(toggle()!.checked).toBe(true);
  expect(host.querySelector("[data-own]")).not.toBeNull();
  bridge({ type: "desk:props-ready", declaration: own(false), rev: "1" });
  expect(toggle()!.checked).toBe(true);
});

it("tells a note which component revision and values its instance is showing", async () => {
  host.className = "app";
  const client = new DeskClient("", "notes");
  const shown = (on: boolean) => ({ rev: 1, props: { on }, component: { id: "main", rev: 1 } });
  instance(client, 1);
  await showProps(resolved(1));
  await vi.waitFor(() => expect(noteView({ cardId: "copy" })).toEqual(shown(true)));
  flushSync(() => toggle()!.click());
  await vi.waitFor(() => expect(noteView({ cardId: "copy" })).toEqual(shown(false)));
  instance(client, 2);
  await vi.waitFor(() => expect(noteView({ cardId: "copy" })).toBeUndefined());
});

it("loads a new snapshot when an instance's source changes", async () => {
  const client = new DeskClient("", "pngs");
  const card = { srcdoc: undefined };
  const png = () => host.querySelector<HTMLImageElement>(".card-png")!;
  const live = () => host.querySelector<HTMLElement>(".card-live")!.style.visibility;
  instance(client, 1, card);
  flushSync(() => host.querySelector<HTMLButtonElement>('[aria-label="Show 2× snapshot"]')!.click());
  flushSync(() => png().dispatchEvent(new Event("load")));
  expect(live()).toBe("hidden");
  const before = png().src;
  instance(client, 2, card);
  expect(png().src).not.toBe(before);
  await vi.waitFor(() => expect(live()).toBe("visible"));
  flushSync(() => png().dispatchEvent(new Event("load")));
  expect(live()).toBe("hidden");
});

describe("editing static text", () => {
  const pick = {
    type: "desk:element-picked", selector: "body > p", tag: "p", textSnippet: "Plans", outerHtmlSnippet: "<p>Plans</p>",
    cardId: "other", baseVersion: "forged", newText: "Injected",
  };
  const source = { id: "plan", kind: "html", rev: 1, baseVersion: "first", content: "<p>Plans</p>", truncated: false };
  const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") || b.textContent) === label);
  const click = (label: string) => flushSync(() => button(label)!.click());
  const input = () => document.querySelector("textarea");
  const dialog = () => document.querySelector<HTMLDialogElement>("dialog.text-editor")!;
  const setup = (raw = source) => {
    const client = new DeskClient("", "demo");
    client.online = true;
    const mark = vi.fn();
    const inspect = vi.fn();
    const refresh = vi.fn();
    const request = vi.fn().mockResolvedValueOnce(Response.json(raw));
    vi.stubGlobal("fetch", request);
    const show = (inspecting = false, rev = 1) => flushSync(() => root.render(view(inspecting, rev)));
    function view(inspecting: boolean, rev: number) {
      return createElement(ArtifactCard, {
        ...renderCard(client, "plan", rev, inspecting).props,
        card: { ...PLAN, srcdoc: undefined, url: "https://desk.test/s/plan", rev },
        onInspect: (id) => root.render(view(id !== null, rev)),
        onPicked: inspect,
        onMark: mark,
        onApplied: refresh,
      });
    }
    show();
    return { client, request, mark, inspect, refresh, show };
  };
  const preview = async () => {
    click("Edit text");
    bridge(pick);
    await vi.waitFor(() => expect(input()?.value).toBe("Plans"));
    expect(document.activeElement).toBe(input());
    expect(button("Preview change")!.disabled).toBe(true);
    const field = input()!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(field, "<b>Now & then</b>");
    flushSync(() => field.dispatchEvent(new Event("input", { bubbles: true })));
    click("Preview change");
  };

  it("requires a human pick mode and confirmation, then undoes only against the saved version", async () => {
    const { request, mark, refresh, show } = setup();
    bridge(pick);
    expect(mark).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    await preview();
    bridge(pick);
    expect(document.querySelector("dialog b")).toBeNull();
    expect(dialog()?.textContent).toContain("<b>Now & then</b>");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![0]).toBe("/v1/cards/plan?raw=1&board=demo");
    request.mockResolvedValueOnce(Response.json({ ...source, rev: 5, baseVersion: "second" }))
      .mockResolvedValueOnce(Response.json({ ...source, rev: 6, baseVersion: "third" }));
    click("Save change");
    await vi.waitFor(() => expect(button("Undo edit")).toBeDefined());
    show(false, 5);
    click("Undo edit");
    await vi.waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(mark).not.toHaveBeenCalled();
    const oldText = source.content;
    const newText = "<p>&lt;b&gt;Now &amp; then&lt;/b&gt;</p>";
    expect(request.mock.calls.slice(1).map(([url, init]) => [url, init.method, init.headers["If-Match"], JSON.parse(init.body)])).toEqual([
      ["/v1/cards/plan?board=demo", "PUT", "first", { kind: "html", content: { oldText, newText } }],
      ["/v1/cards/plan?board=demo", "PUT", "second", { kind: "html", content: { oldText: newText, newText: oldText } }],
    ]);
    expect(new Set(request.mock.calls.slice(1).map(([, init]) => init.headers["Idempotency-Key"])).size).toBe(2);
  });

  it.each([{ ...source, rev: 2 }, { ...source, content: source.content.repeat(2) }, { ...source, truncated: true }])(
    "offers a Mark only on request when the source cannot be verified", async (raw) => {
      const { request, mark, inspect } = setup(raw);
      click("Edit text");
      bridge(pick);
      await vi.waitFor(() => expect(button("Leave a Mark")).toBeDefined());
      expect(mark).not.toHaveBeenCalled();
      click("Leave a Mark");
      expect(inspect).not.toHaveBeenCalled();
      expect(mark).toHaveBeenCalledWith("plan", expect.objectContaining({ element: expect.objectContaining({ selector: "body > p" }) }));
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps focus and wheel input off the canvas, and clears a natively closed edit", async () => {
    const { inspect, mark } = setup();
    const wheel = vi.fn();
    host.addEventListener("wheel", wheel);
    await preview();
    expect(dialog().contains(document.activeElement)).toBe(true);
    dialog().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 300 }));
    expect(wheel).not.toHaveBeenCalled();
    flushSync(() => dialog().close());
    expect(dialog()).toBeNull();
    click("Inspect element");
    bridge(pick);
    expect(inspect).toHaveBeenCalledOnce();
    expect(mark).not.toHaveBeenCalled();
  });

  it("restores a forced native close during a write and keeps Undo reachable", async () => {
    const { request } = setup();
    await preview();
    let finish!: (response: Response) => void;
    request.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }));
    click("Save change");
    const panel = dialog();
    expect(panel.contains(document.activeElement)).toBe(true);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(panel.dispatchEvent(new Event("cancel", { cancelable: true }))).toBe(false);
    flushSync(() => panel.close());
    expect(panel.open).toBe(true);
    finish(Response.json({ ...source, rev: 2, baseVersion: "second" }));
    await vi.waitFor(() => expect(button("Undo edit")).toBeDefined());
    expect(panel.open).toBe(true);
    expect(panel.contains(document.activeElement)).toBe(true);
    flushSync(() => panel.close());
    expect(dialog()).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps a draft on Back and discards it on Cancel without saving or pinning", async () => {
    const { request, mark } = setup();
    await preview();
    click("Back");
    expect(input()?.value).toBe("<b>Now & then</b>");
    click("Cancel");
    bridge(pick);
    expect(dialog()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
  });

  it("refuses an undo once the saved revision is superseded", async () => {
    const { show, request } = setup();
    await preview();
    request.mockResolvedValueOnce(Response.json({ ...source, rev: 2, baseVersion: "second" }));
    click("Save change");
    await vi.waitFor(() => expect(button("Undo edit")).toBeDefined());
    show(false, 3);
    expect(button("Undo edit")).toBeUndefined();
    expect(button("Leave a Mark")).toBeDefined();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rechecks write access at confirmation and hides editing on a read-only Board", async () => {
    const { client, request, show, mark } = setup();
    await preview();
    client.readonly = true;
    click("Save change");
    await vi.waitFor(() => expect(dialog().querySelector('[role="alert"]')).not.toBeNull());
    expect(button("Leave a Mark")).toBeUndefined();
    expect(mark).not.toHaveBeenCalled();
    click("Cancel");
    show();
    expect(button("Edit text")).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("disables confirmation when another revision arrives during preview", async () => {
    const { show, request } = setup();
    await preview();
    show(false, 2);
    expect(button("Save change")).toBeUndefined();
    expect(button("Leave a Mark")).toBeDefined();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("doesn't replay a refused write or offer undo after a conflict", async () => {
    const { client, request } = setup();
    await preview();
    request.mockResolvedValueOnce(new Response(null, { status: 409 }));
    click("Save change");
    await vi.waitFor(() => expect(button("Leave a Mark")).toBeDefined());
    expect(button("Undo edit")).toBeUndefined();
    await client.replay();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("comments on the clicked element without opening the inspector, and saves one note for two quick picks", () => {
    const { client, mark, inspect } = setup();
    mark.mockImplementation(() => root.render(createElement(ArtifactCard, renderCard(client, "plan", 1).props)));
    click("Comment on an element");
    expect(button("Cancel comment")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Inspect element")?.getAttribute("aria-pressed")).toBeNull();
    const { contentWindow: source } = host.querySelector("iframe")!;
    for (const selector of ["h1", "h2"]) window.dispatchEvent(new MessageEvent("message", { source, origin: "null", data: { ...pick, selector } }));
    expect(mark).toHaveBeenCalledExactlyOnceWith("plan", expect.objectContaining({ element: expect.objectContaining({ selector: "h1" }) }));
    expect(inspect).not.toHaveBeenCalled();
  });

  it("cancels a comment, or turns it into an inspection, without leaving a note", () => {
    const { mark, inspect } = setup();
    click("Comment on an element");
    click("Cancel comment");
    bridge(pick);
    click("Comment on an element");
    click("Inspect element");
    bridge(pick);
    expect(mark).not.toHaveBeenCalled();
    expect(inspect).toHaveBeenCalledOnce();
  });

  it("leaves no note for a click on a page that is being replaced", () => {
    const { mark, show } = setup();
    host.querySelector("iframe")!.dispatchEvent(new Event("load"));
    click("Comment on an element");
    show(true, 2);
    bridge(pick);
    expect(mark).not.toHaveBeenCalled();
    expect(button("Comment on an element")).toBeDefined();
  });

  it("offers Inspect but no comment on a read-only Board", () => {
    const { client, show } = setup();
    client.readonly = true;
    show();
    expect([button("Comment on an element"), button("Inspect element") !== undefined]).toEqual([undefined, true]);
  });
});

describe("editing a Markdown card", () => {
  const source = { id: "plan", kind: "md", rev: 1, baseVersion: "first", content: "# Heading\n\nBody", truncated: false };
  const edit = () => host.querySelector<HTMLButtonElement>('button[aria-label="Edit Markdown"]');
  const save = () => host.querySelector<HTMLButtonElement>(".md-save")!;
  const setup = (readonly = false) => {
    const client = new DeskClient("", "demo");
    client.online = true;
    client.readonly = readonly;
    const request = vi.fn().mockResolvedValueOnce(Response.json(source));
    vi.stubGlobal("fetch", request);
    const show = (rev: number) => flushSync(() => root.render(createElement(ArtifactCard, {
      ...renderCard(client, "plan", rev).props,
      card: { ...PLAN, rev, kind: "md", srcdoc: undefined },
    })));
    show(1);
    return { request, show };
  };

  it("keeps the draft on rejection, and saves reordered Markdown with the original precondition", async () => {
    const { request } = setup();
    flushSync(() => edit()!.click());
    await vi.waitFor(() => expect(save()?.disabled).toBe(true));
    const handle = host.querySelector<HTMLButtonElement>(".md-grip")!;
    flushSync(() => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    request.mockResolvedValueOnce(new Response(null, { status: 412 }));
    flushSync(() => save().click());
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t save"));
    expect(request.mock.calls[1]).toMatchObject(["/v1/cards/plan?board=demo", {
      method: "PUT", headers: { "If-Match": "first", "Idempotency-Key": expect.any(String) },
      body: JSON.stringify({ kind: "md", content: "Body\n\n# Heading" }),
    }]);
    request.mockResolvedValueOnce(Response.json({ ...source, rev: 2, baseVersion: "second" }));
    flushSync(() => save().click());
    await vi.waitFor(() => expect(edit()).toBeTruthy());
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("blocks stale saves and hides the entry point on read-only boards", async () => {
    setup(true);
    expect(edit()).toBeNull();
    const { request, show } = setup();
    flushSync(() => edit()!.click());
    await vi.waitFor(() => expect(save()).toBeTruthy());
    flushSync(() => host.querySelector<HTMLButtonElement>(".md-preview")!.click());
    expect(host.querySelector("textarea")?.value).toBe("# Heading");
    show(2);
    expect(save().disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Newer revision");
    expect(request).toHaveBeenCalledTimes(1);
  });
});
