// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { cameraTransform, fitBounds, MAX_ZOOM, snapCameraToDpr } from "../engine/camera";
import { saveCamera } from "../engine/savedCamera";
import { ToastStore } from "../engine/toasts";
import { scrollStates } from "../primitives/liveCardFrames";
import { savedCanvas } from "../testCanvas";

interface WireCard {
  readonly id: string;
  readonly frame: Readonly<Record<string, number>>;
}

const card = (id: string, x: number, y: number): WireCard => ({ id, frame: { x, y, w: 200, h: 150 } });
const box = (id: string, y: number) => ({ id, seed: 1, kind: "rect", x1: 100, y1: y, x2: 200, y2: y + 60 });

const toasts = new ToastStore();
let root: Root;
let host: HTMLElement;
let server: { seq: number; marks?: object[]; cards: WireCard[]; ink: { id: string }[]; frames: { id: string; x: number }[]; edges: { bend?: unknown }[] };

const find = (selector: string): Element => {
  const element = host.querySelector(selector);
  if (!element) throw new Error(`no ${selector}`);
  return element;
};
const point = (target: string, type: string, x: number, y: number): boolean =>
  flushSync(() => find(target).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y })));
const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key, ...init })));
const serverX = (id: string) => server.cards.find((c) => c.id === id)?.frame.x;

const source = { postMessage: vi.fn() };

beforeEach(async () => {
  source.postMessage.mockClear();
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(function (this: HTMLIFrameElement) {
    return this.title === "a" ? source as unknown as Window : null;
  });
  server = {
    seq: 1,
    cards: [card("a", 100, 100), card("b", 500, 100), card("z", 100, 800)],
    ink: [box("mine", 500)],
    frames: [{ id: "f", name: "F", x: 60, y: 40, w: 300, h: 300 } as { id: string; x: number }],
    edges: [{ id: "a->b", from: "a", to: "b" } as { bend?: unknown }],
  };
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("EventSource", undefined);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === "PUT") server = { ...server, ...savedCanvas(server, body) };
    else if (init.method === "PATCH") {
      const { edges, ...frame } = body;
      if (edges) server.edges = edges;
      server.cards = server.cards.map((c) => (url.includes(`/${c.id}/`) ? { ...c, frame: { ...c.frame, ...frame } } : c));
    }
    return Response.json({ ...server, cards: server.cards.map((c) => ({ title: c.id, kind: "md", rev: 1, ...c })) });
  });
  saveCamera({ x: 0, y: 0, z: 1 }, "main");
  host = document.createElement("div");
  root = createRoot(host);
  flushSync(() => root.render(createElement(App, { boardId: "main", toasts })));
  await vi.waitFor(() => find('.card[data-card-id="a"]'));
  const canvas = find(".canvas");
  canvas.setPointerCapture = () => undefined;
  canvas.hasPointerCapture = () => false;
});

afterEach(() => {
  vi.useRealTimers();
  flushSync(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function agentEdits(): Promise<void> {
  await new Promise((painted) => requestAnimationFrame(painted));
  server = {
    ...server,
    seq: server.seq + 1,
    cards: [...server.cards.map((c) => (c.id === "z" ? card("z", 700, 800) : c)), card("c", 900, 100)],
    ink: [...server.ink, box("theirs", 900)],
  };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => find('.card[data-card-id="c"]'));
}

async function expectAgentEditsKept(zX = 700): Promise<void> {
  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() => expect(serverX("z")).toBe(zX));
  expect(server.ink.map((s) => s.id)).toContain("theirs");
  expect(host.querySelector('.card[data-card-id="c"]')).toBeTruthy();
}

it("selects new ink if a refresh arrives mid-marquee", async () => {
  point(".canvas", "pointerdown", 50, 870);
  point(".canvas", "pointermove", 220, 970);
  await agentEdits();
  point(".canvas", "pointermove", 230, 980);
  point(".canvas", "pointerup", 230, 980);
  await vi.waitFor(() => find('[data-rig-handle="se"]'));
  press("Delete");
  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() => expect(server.ink.map((s) => s.id)).toEqual(["mine"]));
});

it("limits the question to cards inside the selected frame", async () => {
  point('[data-frame-label="f"]', "pointerdown", 80, 30);
  point(".canvas", "pointerup", 80, 30);
  const ask = await vi.waitFor(() => find('button[aria-label="Ask about selection"]'));
  flushSync(() => (ask as HTMLButtonElement).click());
  const dialog = await vi.waitFor(() => find('[role="dialog"][data-mode="ask"]'));
  expect(Array.from(dialog.querySelectorAll("figure"), (el) => el.title)).toEqual(["a (a@1)"]);
});

it("keeps an agent's edits when a card is dropped", async () => {
  point('.card[data-card-id="a"]', "pointerdown", 150, 150);
  point(".canvas", "pointermove", 190, 420);
  await agentEdits();
  point(".canvas", "pointerup", 190, 420);
  await expectAgentEditsKept();
  expect(serverX("a")).not.toBe(100);
});

it("keeps an agent's edits when a frame is dropped", async () => {
  point('[data-frame-label="f"]', "pointerdown", 80, 30);
  point(".canvas", "pointermove", 80, 330);
  await agentEdits();
  point(".canvas", "pointerup", 80, 330);
  await expectAgentEditsKept();
  expect(server.frames[0]).toMatchObject({ y: 340 });
  expect(server.cards[0]?.frame).toMatchObject({ y: 400 });
});

it("keeps an agent's edits when an edge is bent", async () => {
  point(".canvas", "pointerdown", 400, 175);
  point(".canvas", "pointerup", 400, 175);
  point("[data-edge-mid]", "pointerdown", 400, 175);
  point(".canvas", "pointermove", 400, 300);
  await agentEdits();
  point(".canvas", "pointerup", 400, 300);
  await expectAgentEditsKept();
  expect(server.edges[0]?.bend).toBeTruthy();
});

it("keeps an agent's edits when a card is resized", async () => {
  point('.card[data-card-id="a"]', "pointerdown", 150, 150);
  point(".canvas", "pointerup", 150, 150);
  point('[data-rig-handle="se"]', "pointerdown", 300, 250);
  point(".canvas", "pointermove", 400, 300);
  await agentEdits();
  point(".canvas", "pointerup", 400, 300);
  await expectAgentEditsKept();
  expect(server.cards[0]?.frame.w).toBeGreaterThan(200);
});

it("keeps an agent's edits when a shape is erased", async () => {
  press("e");
  point(".canvas", "pointerdown", 100, 530);
  await agentEdits();
  point(".canvas", "pointerup", 100, 530);
  await expectAgentEditsKept();
  expect(server.ink.map((s) => s.id)).not.toContain("mine");
});

it("keeps an agent's edits when the tree is tidied", async () => {
  const z = find('.card[data-card-id="z"]') as HTMLElement;
  const start = z.style.transform;
  press("L", { shiftKey: true, code: "KeyL" });
  await vi.waitFor(() => expect(z.style.transform).not.toBe(start));
  await agentEdits();
  await vi.waitFor(() => expect(toasts.snapshot().at(-1)?.text).toBe("Tidied into tree"));
  await expectAgentEditsKept(40);
});

it.each(["move", "resize"])("keeps a note %s when autosave assigns its server id during the drag", async (gesture) => {
  press("n");
  point(".canvas", "pointerdown", 800, 400);
  point(".canvas", "pointerup", 800, 400);
  const text = find(".mark-note textarea") as HTMLTextAreaElement;
  text.value = "Try again";
  flushSync(() => text.dispatchEvent(new Event("input", { bubbles: true })));
  const note = find(".mark-note") as HTMLElement;
  point(gesture === "move" ? "[data-note-handle]" : '[data-note-resize="se"]', "pointerdown", 810, 410);
  point(".canvas", "pointermove", 1070, 510);
  vi.stubGlobal("fetch", async () => Response.json({ id: "m1", text: text.value, status: "open" }));
  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() => expect(note.dataset.markId).toBe("m1"));
  point(".canvas", "pointerup", 1070, 510);
  if (gesture === "move") expect(note.style.transform).toBe("translate(1060px, 500px)");
  else expect(note.style.width).toBe("260px");
});

it("keeps the default height when only a note's width is dragged", async () => {
  press("n");
  point(".canvas", "pointerdown", 800, 400);
  point(".canvas", "pointerup", 800, 400);
  const note = find(".mark-note") as HTMLElement;
  vi.spyOn(note, "offsetHeight", "get").mockReturnValue(900);
  point('[data-note-resize="e"]', "pointerdown", 810, 410);
  point(".canvas", "pointermove", 1070, 510);
  expect(note.style.minHeight).toBe("");
  point(".canvas", "pointerup", 1070, 510);
  expect(note.style.minHeight).toBe("72px");
});

it("pins a note inside the displayed highlight and opens it beside the card", async () => {
  const sectionAnchor = { selector: "body", offsetX: 20, offsetY: 20, fallbackDocX: 20, fallbackDocY: 20 };
  const shape = { ...box("highlight", 320), x1: 120, x2: 220, cardId: "a", sectionAnchor };
  server = { ...server, seq: 2, cards: [card("a", 100, 100)], ink: [shape] };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => find('[data-ink-id="highlight"]'));
  press("n");
  point(".canvas", "pointerdown", 170, 150);
  point(".canvas", "pointerup", 170, 150);
  const note = find(".mark-note") as HTMLElement;
  expect(note.dataset.targetKind).toBe("shape");
  expect(note.style.transform).toBe("translate(332px, 150px)");
  expect(find("[data-leader-mark]").getAttribute("d")).toMatch(/^M 220 150 /);

  point("[data-note-handle]", "pointerdown", 340, 160);
  point(".canvas", "pointermove", 390, 190);
  point(".canvas", "pointerup", 390, 190);
  expect(note.style.transform).toBe("translate(382px, 180px)");
});

it("uses the left margin when another card blocks the right margin", () => {
  press("n");
  point(".canvas", "pointerdown", 150, 150);
  point(".canvas", "pointerup", 150, 150);
  expect((find(".mark-note") as HTMLElement).style.transform).toBe("translate(-140px, 150px)");
});

it("puts a comment on an element in the free margin, outlines that element while writing, and stops picking on a click elsewhere", async () => {
  server = { ...server, seq: 2, cards: server.cards.map((c) => ({ ...c, kind: "html" })) };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => find('[aria-label="Comment on an element"]'));
  const comment = () => flushSync(() => find('.card[data-card-id="a"] [aria-label="Comment on an element"]').dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const orders = () => source.postMessage.mock.calls.map(([message]) => message).filter(({ type }) => type === "desk:inspect");
  document.body.append(host);
  await vi.waitFor(() => expect(host.querySelector('iframe[title="a"]')).not.toBeNull());
  comment();
  expect(orders().at(-1)).toMatchObject({ enabled: true, keep: false });
  point(".canvas", "pointerdown", 700, 600);
  point(".canvas", "pointerup", 700, 600);
  expect(orders().at(-1)).toMatchObject({ enabled: false, keep: false });
  comment();
  const picked = { type: "desk:element-picked", selector: "#buy", tag: "button", textSnippet: "Reserve seat", rect: { x: 10, y: 40, w: 80, h: 30 } };
  flushSync(() => window.dispatchEvent(new MessageEvent("message", { data: picked, source: source as unknown as Window, origin: "null" })));
  const text = find(".mark-note textarea") as HTMLTextAreaElement;
  expect((find(".mark-note") as HTMLElement).style.transform).toBe("translate(-140px, 140px)");
  expect([document.activeElement, text.placeholder]).toEqual([text, "write a comment…"]);
  expect(orders().at(-1)).toMatchObject({ enabled: false, keep: true });
  flushSync(() => text.blur());
  expect(orders().at(-1)).toMatchObject({ enabled: false, keep: false });
  host.remove();
});

it.each([false, true])("keeps a highlighted section and note in place after resize (include card: %s)", async (includeCard) => {
  const sectionAnchor = { selector: "body", offsetX: 20, offsetY: 20, fallbackDocX: 20, fallbackDocY: 20 };
  const shape = { ...box("highlight", 120), x1: 120, x2: 220, cardId: "a", sectionAnchor };
  const mark = { id: "m1", text: "check", target: { ref: { kind: "shape", id: shape.id }, x: 120, y: 120, w: 100, h: 60 }, anchor: { x: 332, y: 130 } };
  server = { ...server, seq: 2, ink: [shape], marks: [mark] };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => find('[data-ink-id="highlight"]'));
  if (includeCard) {
    point(".canvas", "pointerdown", 80, 80);
    point(".canvas", "pointermove", 320, 270);
    point(".canvas", "pointerup", 320, 270);
  } else {
    point(".canvas", "pointerdown", 120, 150);
    point(".canvas", "pointerup", 120, 150);
  }
  await vi.waitFor(() => find('[data-rig-handle="nw"]'));
  point('[data-rig-handle="nw"]', "pointerdown", 120, 120);
  point(".canvas", "pointermove", 140, 130);
  point(".canvas", "pointerup", 140, 130);
  if (includeCard) {
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(server.ink[0]).toMatchObject({
      x1: 138, x2: 228, sectionAnchor: { offsetX: 18, fallbackDocX: 18 },
    }));
    expect((find(".mark-note") as HTMLElement).style.transform).toMatch(/^translate\(340px,/);
    return;
  }
  expect((find(".mark-note") as HTMLElement).style.transform).toBe("translate(332px, 140px)");
  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() => expect(server.ink[0]).toMatchObject({
    x1: 140, y1: 130, x2: 220, y2: 180,
    sectionAnchor: { offsetX: 40, offsetY: 30, fallbackDocX: 40, fallbackDocY: 30 },
  }));
});

it("anchors a moved shape to the card's answer unless the move was undone first", async () => {
  const sectionAnchor = { selector: "body", offsetX: 20, offsetY: 20, fallbackDocX: 20, fallbackDocY: 20 };
  server = { ...server, seq: 2, ink: [{ ...box("pinned", 120), x1: 120, x2: 160, y2: 150, cardId: "a", sectionAnchor } as { id: string }] };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => find('[data-ink-id="pinned"]'));
  const move = (dx: number): void => {
    point(".canvas", "pointerdown", 120, 135);
    point(".canvas", "pointermove", 120 + dx, 135);
    point(".canvas", "pointerup", 120 + dx, 135);
  };
  const cardAnswers = async (selector: string): Promise<void> => {
    const { requestId } = source.postMessage.mock.calls.map(([message]) => message).findLast((message) => message.type === "desk:resolve-anchor");
    const data = { type: "desk:anchor-resolved", requestId, selector, rect: { x: 0, y: 0, w: 200, h: 90 }, scrollTop: 0 };
    window.dispatchEvent(new MessageEvent("message", { data, source: source as unknown as Window, origin: "null" }));
    await Promise.resolve();
    window.dispatchEvent(new Event("pagehide"));
  };
  move(60);
  press("z", { metaKey: true });
  await cardAnswers("late");
  await vi.waitFor(() => expect(server.ink).toEqual([expect.objectContaining({ x1: 120, sectionAnchor })]));
  move(60);
  await cardAnswers("p");
  await vi.waitFor(() => expect(server.ink).toEqual([expect.objectContaining({ sectionAnchor: expect.objectContaining({ selector: "p" }) })]));
});

function drawLine(tool = "p", samples = 8) {
  vi.useFakeTimers();
  press(tool);
  point(".canvas", "pointerdown", 400, 400);
  for (let i = 1; i < samples; i++) point(".canvas", "pointermove", 400 + i * 10, 400);
}

const preview = () => host.querySelector<SVGPathElement>(".layer--ink-draft > g:last-child path")?.style.display === "";

it("previews a held pen stroke, commits on release and undoes the snap in one step", async () => {
  drawLine();
  await vi.advanceTimersByTimeAsync(400);
  point(".canvas", "pointermove", 473, 400);
  await vi.advanceTimersByTimeAsync(99);
  expect(preview()).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await vi.dynamicImportSettled();
  expect(preview()).toBe(true);
  expect(host.querySelector('[data-ink-kind="line"]')).toBeNull();
  point(".canvas", "pointerup", 473, 400);
  expect(preview()).toBe(false);
  find('[data-ink-kind="line"]');
  press("z", { metaKey: true });
  expect(host.querySelector('[data-ink-kind="line"]')).toBeNull();
  expect(host.querySelector('[data-ink-kind="stroke"]')).toBeNull();
  press("z", { metaKey: true, shiftKey: true });
  find('[data-ink-kind="line"]');
});

it("restores raw ink on movement, restarts the clock and discards a cancelled preview", async () => {
  drawLine();
  await vi.advanceTimersByTimeAsync(500);
  await vi.dynamicImportSettled();
  expect(preview()).toBe(true);
  point(".canvas", "pointermove", 474, 400);
  await vi.advanceTimersByTimeAsync(499);
  expect(preview()).toBe(false);
  expect(find(".layer--ink-draft > path").getAttribute("d")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1);
  await vi.dynamicImportSettled();
  expect(preview()).toBe(true);
  press("Escape");
  expect(preview()).toBe(false);
  point(".canvas", "pointerup", 474, 400);
  expect(host.querySelectorAll("[data-ink-id]")).toHaveLength(1);
});

it.each([["p", 7, 600], ["p", 8, 499], ["m", 8, 600]] as const)(
  "leaves %s with %i samples held for %i ms as freehand", async (tool, samples, ms) => {
    drawLine(tool, samples);
    await vi.advanceTimersByTimeAsync(ms);
    await vi.dynamicImportSettled();
    point(".canvas", "pointerup", 400 + (samples - 1) * 10, 400);
    await vi.advanceTimersByTimeAsync(600);
    await vi.dynamicImportSettled();
    expect(preview()).toBe(false);
    find('[data-ink-kind="stroke"]');
  },
);

it("ignores a late recognizer after pointer cancellation even at the same next rest point", async () => {
  drawLine();
  vi.advanceTimersByTime(500);
  point(".canvas", "pointercancel", 470, 400);
  point(".canvas", "pointerdown", 400, 400);
  for (let i = 1; i < 8; i++) point(".canvas", "pointermove", 400 + i * 10, 400);
  await vi.dynamicImportSettled();
  expect(preview()).toBe(false);
  point(".canvas", "pointerup", 470, 400);
  find('[data-ink-kind="stroke"]');
  expect(host.querySelectorAll("[data-ink-id]")).toHaveLength(2);
});

it.each([
  ["select", "v", {}, "marquee", [1, 1, 0, 0]],
  ["pen", "p", {}, "draw", [2, 1, 0, 0]],
  ["rect", "r", {}, "draw", [2, 1, 0, 0]],
  ["arrow", "a", {}, "draw", [2, 1, 0, 0]],
  ["note", "n", {}, null, [1, 1, 1, 1]],
  ["text", "t", {}, null, [1, 1, 0, 1]],
  ["erase", "e", {}, "erase", [1, 1, 0, 0]],
  ["bucket", "b", {}, null, [1, 1, 0, 0]],
  ["laser", "k", {}, "laser", [1, 1, 0, 0]],
  ["frame", "f", {}, "frame-draw", [1, 2, 0, 0]],
  ["hand", "h", {}, "pan", [1, 1, 0, 0]],
  ["middle button", "p", { button: 1 }, "pan", [1, 1, 0, 0]],
  ["right button", "p", { button: 2 }, "pan", [1, 1, 0, 0]],
] as const)("starts and ends the %s gesture from an empty spot", async (_, key, init, during, after) => {
  press(key);
  const canvas = find(".canvas");
  const fire = (type: string, x: number, y: number) =>
    flushSync(() => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y, ...init })));
  fire("pointerdown", 900, 500);
  expect(canvas.getAttribute("data-gesture")).toBe(during);
  fire("pointermove", 1000, 600);
  fire("pointerup", 1000, 600);
  expect(canvas.getAttribute("data-gesture")).toBeNull();
  await vi.dynamicImportSettled();
  await vi.waitFor(() => expect([
    host.querySelectorAll("[data-ink-id]").length,
    host.querySelectorAll("[data-frame-id]").length,
    host.querySelectorAll(".mark-note").length,
    host.querySelectorAll("textarea").length,
  ]).toEqual(after));
});

it("pinches with two touches, ignores a third finger lifting, then pans with the finger left down", () => {
  const canvas = find(".canvas");
  const world = find(".world");
  const before = world.getAttribute("style");
  const touch = (type: string, pointerId: number, x: number) =>
    flushSync(() => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, pointerType: "touch", clientX: x, clientY: 500 })));
  touch("pointerdown", 1, 800);
  touch("pointerdown", 2, 900);
  expect(canvas.getAttribute("data-gesture")).toBe("pinch");
  touch("pointermove", 2, 1000);
  touch("pointerup", 3, 1000);
  expect(canvas.getAttribute("data-gesture")).toBe("pinch");
  touch("pointerup", 2, 1000);
  expect(canvas.getAttribute("data-gesture")).toBe("pan");
  expect(world.getAttribute("style")).not.toBe(before);
  touch("pointerup", 1, 800);
  expect(canvas.getAttribute("data-gesture")).toBeNull();
});

describe("one finger on the Board", () => {
  const touch = (target: string, type: string, x: number, y: number) =>
    flushSync(() => find(target).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", clientX: x, clientY: y })));
  const cardA = '.card[data-card-id="a"]';
  const tap = (target: string, x: number, y: number) => {
    touch(target, "pointerdown", x, y);
    touch(".canvas", "pointermove", x + 3, y + 3);
    touch(".canvas", "pointerup", x + 3, y + 3);
  };
  const worldTransform = () => (find(".world") as HTMLElement).style.transform;
  const saved = () => window.dispatchEvent(new Event("pagehide"));

  it("pans from an unselected card and leaves the card where it was", async () => {
    const before = worldTransform();
    touch(cardA, "pointerdown", 150, 150);
    expect(find(".canvas").getAttribute("data-gesture")).toBe("pan");
    touch(".canvas", "pointermove", 250, 260);
    touch(".canvas", "pointerup", 250, 260);
    await vi.waitFor(() => expect(worldTransform()).not.toBe(before));
    saved();
    expect(find(cardA).hasAttribute("data-selected")).toBe(false);
    expect(serverX("a")).toBe(100);
  });

  it("follows only the finger that started the pan", async () => {
    const other = (type: string, x: number) =>
      flushSync(() => find(".canvas").dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 2, pointerType: "touch", clientX: x, clientY: 150 })));
    touch(cardA, "pointerdown", 150, 150);
    touch(".canvas", "pointermove", 180, 150);
    await vi.waitFor(() => expect(worldTransform()).toContain("translate(30px"));
    other("pointermove", 900);
    await new Promise((painted) => requestAnimationFrame(painted));
    expect(worldTransform()).toContain("translate(30px");
    other("pointerup", 900);
    expect(find(".canvas").getAttribute("data-gesture")).toBe("pan");
    touch(".canvas", "pointerup", 180, 150);
    expect(find(".canvas").getAttribute("data-gesture")).toBeNull();
  });

  it("selects on a tap, then drags the selected card", async () => {
    const before = worldTransform();
    tap(cardA, 150, 150);
    expect(find(cardA).hasAttribute("data-selected")).toBe(true);
    expect(worldTransform()).toBe(before);
    touch(cardA, "pointerdown", 150, 150);
    expect(find(".canvas").getAttribute("data-gesture")).toBe("move");
    touch(".canvas", "pointermove", 190, 420);
    await new Promise((painted) => requestAnimationFrame(painted));
    touch(".canvas", "pointerup", 190, 420);
    saved();
    await vi.waitFor(() => expect(serverX("a")).not.toBe(100));
  });

  it.each(["select", "hand"])("opens a card on a double tap with the %s tool", async (tool) => {
    if (tool === "hand") press("h");
    tap(cardA, 150, 150);
    expect(document.querySelector(".dive")).toBeNull();
    tap(cardA, 150, 150);
    await vi.waitFor(() => expect(document.querySelector(".dive")).not.toBeNull());
  });
});

it("pans over an overflowing card until the card is selected", async () => {
  await vi.waitFor(() => expect(scrollStates.has("a")).toBe(true));
  scrollStates.set("a", { top: 0, max: 400 });
  const wheel = (timeStamp: number) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40, clientX: 150, clientY: 150 });
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    find('.card[data-card-id="a"]').dispatchEvent(event);
  };
  wheel(1000);
  expect(scrollStates.get("a")?.top).toBe(0);
  point('.card[data-card-id="a"]', "pointerdown", 150, 150);
  point(".canvas", "pointerup", 150, 150);
  wheel(2000);
  expect(scrollStates.get("a")?.top).toBe(40);
});

it.each([
  ["scrolls a Card that needs its own layer only while it is the only one selected", false],
  ["keeps the picture of a selected Card on a touch screen", true],
])("in Safari %s", async (_, touch) => {
  vi.stubGlobal("GestureEvent", class {});
  if (touch) vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  await mountAt(1);
  find(".canvas").setPointerCapture = () => undefined;
  const says = (data: object) => flushSync(() => window.dispatchEvent(new MessageEvent("message", { data, source: source as unknown as Window, origin: "null" })));
  const live = () => host.querySelector('iframe[title="a"]') !== null;
  const click = (id: string, x: number, shiftKey = false) => {
    flushSync(() => find(`.card[data-card-id="${id}"]`).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, clientX: x, clientY: 150, shiftKey })));
    point(".canvas", "pointerup", x, 150);
  };
  await vi.waitFor(() => expect(live()).toBe(true));
  await vi.waitFor(() => {
    says({ type: "desk:height", height: 2_000 });
    says({ type: "desk:layers", needed: true });
    expect(live()).toBe(false);
  });
  click("b", 550);
  expect(live()).toBe(false);
  click("a", 150);
  expect(find('.card[data-card-id="a"]').hasAttribute("data-selected")).toBe(true);
  expect(live()).toBe(!touch);
  if (touch) return;
  await vi.waitFor(() => expect(scrollStates.get("a")?.max).toBeGreaterThan(0));
  find('.card[data-card-id="a"]').dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 200, clientX: 150, clientY: 150 }));
  await vi.waitFor(() => expect(scrollStates.get("a")?.top).toBe(200));
  const scrolls = () => source.postMessage.mock.calls.map(([message]) => message).filter(({ type }) => type === "desk:scroll");
  expect(scrolls()).toEqual([]);
  says({ type: "desk:height", height: 2_000 });
  expect(scrolls()).toEqual([{ type: "desk:scroll", dy: 200 }]);
  click("b", 550, true);
  expect(host.querySelectorAll(".card[data-selected]")).toHaveLength(2);
  expect(live()).toBe(false);
});

describe("Fit selection", () => {
  const view = () => (find(".world") as HTMLElement).style.transform;
  const fit = () => press("@", { code: "Digit2", shiftKey: true, cancelable: true });
  const expected = (x: number, y: number, w: number, h: number) =>
    cameraTransform(snapCameraToDpr(fitBounds({ x, y, w, h }, { w: 1000, h: 800 }, 72, MAX_ZOOM, { top: 44 })));

  beforeEach(() => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query.includes("reduced-motion") ? ({ ...matchMedia(query), matches: true }) : matchMedia(query));
    vi.spyOn(find(".canvas"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 800));
    window.dispatchEvent(new Event("resize"));
  });

  it("leaves an empty selection alone and fits only the selected card, note, rotated stroke and rectangle", async () => {
    const start = view();
    expect(fit()).toBe(true);
    expect(view()).toBe(start);
    const rotation = Math.PI / 2;
    const stroke = { id: "pen", kind: "stroke", seed: 2, size: 2, points: [[350, 300, 1], [410, 300, 1]], rotation };
    const rect = { ...box("mine", 500), rotation };
    server.ink = [stroke, rect];
    server.marks = [{ id: "m1", text: "Check", anchor: { x: 50, y: 380 } }];
    await agentEdits();
    point(".canvas", "pointerdown", 30, 15);
    point(".canvas", "pointermove", 450, 600);
    await vi.waitFor(() => find('[data-rig-handle="se"]'));
    point(".canvas", "pointerup", 450, 600);
    expect(fit()).toBe(false);
    expect(view()).toBe(expected(50, 100, 330, 480));
    expect(find('.card[data-card-id="a"]').hasAttribute("data-selected")).toBe(true);
    press("!", { code: "Digit1", shiftKey: true });
    expect(view()).not.toBe(expected(50, 100, 330, 480));
  });

  it("fits the selected frame from the command palette", async () => {
    point('[data-frame-label="f"]', "pointerdown", 80, 30);
    point(".canvas", "pointerup", 80, 30);
    press("k", { metaKey: true });
    const action = await vi.waitFor(() => find('[data-command="action:fit-selection"]'));
    flushSync(() => (action as HTMLElement).click());
    expect(view()).toBe(expected(60, 40, 300, 300));
  });

  it("fits the selected edge between card boundaries", () => {
    point(".canvas", "pointerdown", 400, 175);
    point(".canvas", "pointerup", 400, 175);
    fit();
    expect(view()).toBe(expected(300, 175, 200, 0));
  });
});

describe("trackpad momentum", () => {
  let now: number;
  const coast = (deltas: readonly number[], metaKey = false, target = ".canvas") => {
    for (const deltaY of deltas) {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, clientX: 150, clientY: 150 });
      // why: happy-dom drops the modifier keys from a WheelEvent.
      Object.defineProperties(event, { timeStamp: { value: (now += 16) }, metaKey: { value: metaKey } });
      flushSync(() => find(target).dispatchEvent(event));
    }
  };
  const view = () => (find(".world") as HTMLElement).style.transform;
  const frame = () => new Promise((painted) => requestAnimationFrame(painted));
  const settled = async () => {
    for (let last = ""; last !== view(); ) {
      last = view();
      for (let i = 0; i < 5; i++) await frame();
    }
    return view();
  };
  const fit = () => press("!", { code: "Digit1", shiftKey: true });

  beforeEach(() => {
    now = 1000;
    vi.spyOn(find(".canvas"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 800));
    window.dispatchEvent(new Event("resize"));
  });

  it.each([false, true])("finishes Fit while a scroll coasts (reduced motion: %s)", async (reduced) => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query.includes("reduced-motion") ? ({ ...matchMedia(query), matches: reduced }) : matchMedia(query));
    const start = view();
    fit();
    const fitted = await settled();
    expect(fitted).not.toBe(start);
    coast([4, 30, 80, 76, 72]);
    fit();
    coast([68, 64, 60]);
    await frame();
    coast([50, 40, 20, 8, 2, 1]);
    expect(await settled()).toBe(fitted);
    coast([6]);
    expect(await settled()).not.toBe(fitted);
  });

  it("gives a new swipe after Fit to the selected card", async () => {
    const cardA = '.card[data-card-id="a"]';
    point(cardA, "pointerdown", 150, 150);
    point(".canvas", "pointerup", 150, 150);
    await settled();
    coast([30, 12]);
    fit();
    coast([3, 1]);
    const fitted = await settled();
    scrollStates.set("a", { top: 0, max: 400 });
    now += 84;
    coast([6, 6, 6], false, cardA);
    expect(await settled()).toBe(fitted);
    expect(scrollStates.get("a")?.top).toBeGreaterThan(0);
  });

  it("keeps panning when ⌘ goes down during a coast", async () => {
    coast([4, 30, 80]);
    coast([76, 60, 30], true);
    expect(await settled()).toBe("translate(0px, -280px) scale(1)");
    coast([45], true);
    expect(await settled()).not.toContain("scale(1)");
  });

  it("keeps scrolling the selected card when ⌘ goes down during a coast", async () => {
    const cardA = '.card[data-card-id="a"]';
    point(cardA, "pointerdown", 150, 150);
    point(".canvas", "pointerup", 150, 150);
    const before = await settled();
    scrollStates.set("a", { top: 0, max: 400 });
    coast([4, 30, 80], false, cardA);
    coast([70, 40], true, cardA);
    expect(scrollStates.get("a")?.top).toBe(224);
    expect(await settled()).toBe(before);
  });
});

const mountAt = async (z: number) => {
  flushSync(() => root.unmount());
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ x: 0, y: 0, zoom: z }), setItem: () => undefined, removeItem: () => undefined });
  root = createRoot(host);
  flushSync(() => root.render(createElement(App, { boardId: "main", toasts })));
  await vi.waitFor(() => find('.card[data-card-id="a"]'));
  return {
    live: Array.from(host.querySelectorAll("iframe"), (el) => el.title),
    scales: Array.from(host.querySelectorAll(".card-png"), (el) => /scale=([\d.]+)/.exec(el.getAttribute("src") ?? "")?.[1]),
    safari: find(".world").hasAttribute("data-safari"),
  };
};
const failPictures = () => {
  for (const picture of host.querySelectorAll(".card-png")) flushSync(() => picture.dispatchEvent(new Event("error")));
};

it("in Safari shows snapshots when zoomed out, and live pages only for the Cards in view when zoomed in", async () => {
  vi.stubGlobal("GestureEvent", class {});
  vi.stubGlobal("devicePixelRatio", 2);
  expect(await mountAt(0.2)).toEqual({ live: [], scales: ["0.5", "0.5", "0.5"], safari: true });
  expect(await mountAt(0.4)).toEqual({ live: [], scales: ["1", "1", "1"], safari: true });
  expect(await mountAt(4)).toEqual({ live: ["a"], scales: ["0.5", "0.5", "0.5"], safari: true });

  await mountAt(0.2);
  failPictures();
  expect(host.querySelectorAll("iframe")).toHaveLength(3);
});

it("outside Safari shows snapshots only on a zoomed-out Board with over 100 Cards, and turns every Card without one live", async () => {
  vi.useFakeTimers();
  const fill = (count: number) => {
    server.cards = Array.from({ length: count }, (_, i) => card(i === 0 ? "a" : `n${i}`, (i % 12) * 220, Math.floor(i / 12) * 170));
  };
  const mountFake = async (z: number) => {
    flushSync(() => root.unmount());
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ x: 0, y: 0, zoom: z }), setItem: () => undefined, removeItem: () => undefined });
    root = createRoot(host);
    flushSync(() => root.render(createElement(App, { boardId: "main", toasts })));
    for (let step = 0; step < 20 && !host.querySelector('.card[data-card-id="a"]'); step += 1) {
      await vi.advanceTimersByTimeAsync(10);
    }
    find('.card[data-card-id="a"]');
    return {
      scales: Array.from(host.querySelectorAll(".card-png"), (el) => /scale=([\d.]+)/.exec(el.getAttribute("src") ?? "")?.[1]),
      safari: find(".world").hasAttribute("data-safari"),
    };
  };
  const pages = () => host.querySelectorAll("iframe").length;
  fill(100);
  expect((await mountFake(0.2)).scales).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(pages()).toBeGreaterThan(0);

  fill(101);
  const far = await mountFake(0.2);
  await vi.advanceTimersByTimeAsync(200);
  expect([pages(), far.scales.length, far.safari]).toEqual([0, 101, false]);
  expect((await mountFake(1)).scales).toEqual(far.scales);
  for (let step = 0; step < 20 && pages() === 0; step += 1) await vi.advanceTimersByTimeAsync(50);
  expect(pages()).toBeGreaterThan(0);

  for (let step = 0; step < 40 && pages() > 0; step += 1) {
    press("-", { ctrlKey: true });
    await vi.advanceTimersByTimeAsync(300);
  }
  expect(pages()).toBe(0);
  await vi.advanceTimersByTimeAsync(3_000);
  for (let step = 0; step < 40 && pages() === 0; step += 1) {
    press("=", { ctrlKey: true });
    await vi.advanceTimersByTimeAsync(20);
  }
  const mounted = pages();
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(40);

  await mountFake(0.2);
  failPictures();
  for (let step = 0; step < 120 && pages() < 101; step += 1) await vi.advanceTimersByTimeAsync(60);
  expect(pages()).toBe(101);
});
