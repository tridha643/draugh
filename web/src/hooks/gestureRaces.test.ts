// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { saveCamera } from "../engine/camera";
import { ToastStore } from "../engine/toasts";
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
let server: { seq: number; cards: WireCard[]; ink: { id: string }[]; frames: { id: string; x: number }[]; edges: { bend?: unknown }[] };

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

/** An agent moves card `z`, adds card `c` and draws, and the browser shows it while the gesture is still going. */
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
  // Any canvas save goes out 200 ms after the gesture, or at once when the page hides.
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
  // Tidying placed `z` itself.
  await expectAgentEditsKept(40);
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

it("pinches with two touches and ignores a third finger lifting", () => {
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
  expect(canvas.getAttribute("data-gesture")).toBeNull();
  expect(world.getAttribute("style")).not.toBe(before);
});
