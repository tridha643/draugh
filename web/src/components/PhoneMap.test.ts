// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { cameraTransform, panBy } from "../engine/camera";
import { saveCamera } from "../engine/savedCamera";
import { ToastStore } from "../engine/toasts";
import "./PhoneMap";

const BUTTON = ".phone-map button";
const PANEL = ".phone-map__panel:not([data-leaving])";
const PEEK = ".phone-map__peek:not([data-leaving])";
let root: Root;
let host: HTMLElement;
let vibrate: ReturnType<typeof vi.fn>;
let cards: { id: string; frame: object }[];

const card = (id: string, column: number, row: number) => ({ id, title: id, kind: "md", rev: 1, frame: { x: column * 540, y: row * 420, w: 460, h: 340 } });
const find = (selector: string): HTMLElement => {
  const element = host.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`no ${selector}`);
  return element;
};
const send = (target: string, type: string, x: number, y: number, init: PointerEventInit = {}) =>
  act(async () => void find(target).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, ...init })));
const drag = async (target: string, dx: number, dy: number, up = "pointerup") => {
  await send(target, "pointerdown", 200, 300);
  await send(target, "pointermove", 200 + dx, 300 + dy);
  await send(target, up, 200 + dx, 300 + dy);
};
const click = (target: string) => act(async () => find(target).click());
const hold = async () => {
  await send(BUTTON, "pointerdown", 100, 600);
  await act(async () => new Promise((done) => setTimeout(done, 320)));
};
const centered = (): string | undefined => {
  const [, x = 0, y = 0, z = 1] = (/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(find(".world").style.transform) ?? []).map(Number);
  const near = (value: number, goal: number) => Math.abs(value - goal) < 2;
  return cards.map(({ id }) => id).find((id) => {
    const { frame } = cards.find((each) => each.id === id) as ReturnType<typeof card>;
    return near((frame.x + 230) * z + x, 195) && near((frame.y + 170) * z + y, 60 + (664 - 144) / 2) && z > 0.7;
  });
};
const start = async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(App, { boardId: "main", toasts: new ToastStore() })));
  await vi.waitFor(() => act(async () => void find(BUTTON)));
  await vi.waitFor(() => act(async () => void find(".card[data-card-id]")));
  Object.assign(find(".canvas"), { setPointerCapture: () => undefined, hasPointerCapture: () => false });
};
const openCard = async (id: string) => {
  await click(BUTTON);
  await click(`[data-map-card="${id}"]`);
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("hover: none") || query.includes("reduced-motion"), addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 664);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches(".phone-map__panel, .phone-map__cards") ? new DOMRect(10, 340, 370, 250) : this.matches(".phone-map__all") ? new DOMRect(280, 300, 90, 38) : new DOMRect(0, 0, 390, 664);
  });
  vibrate = vi.fn();
  Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
  cards = [card("a", 0, 0), card("b", 1, 0), card("c", 1, 1)];
  const marks = [{ id: "m", seq: 1, cardId: "b", status: "open", authorKind: "human", createdAt: "2026-01-01T00:00:00Z", strokes: [], shapes: [], note: { text: "look", x: 0, y: 0 } }];
  vi.stubGlobal("localStorage", new Storage());
  vi.stubGlobal("EventSource", undefined);
  vi.stubGlobal("fetch", async () => Response.json({ seq: 1, cards, ink: [{ id: "box", seed: 1, kind: "rect", x1: 150, y1: 100, x2: 250, y2: 180 }], frames: [], edges: [{ id: "a->b", from: "a", to: "b" }], marks }));
  saveCamera({ x: 0, y: 0, z: 0.3 }, "main");
  await start();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(navigator, "vibrate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens the map on a tap, goes to the tapped Card and closes", async () => {
  await click(BUTTON);
  expect(find(BUTTON).getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll(`${PANEL} [data-map-card]`)).toHaveLength(3);
  expect(host.querySelector(`${PANEL} [aria-current]`)).toBeNull();
  expect(find(".phone-map__title").textContent).toBe("3 Cards");
  await click('[data-map-card="b"]');
  expect(host.querySelector(PANEL)).toBeNull();
  expect(centered()).toBe("b");
  expect(host.querySelector(".phone-map [data-here]")).not.toBeNull();
  await click(BUTTON);
  expect(find('[data-map-card="b"]').getAttribute("aria-current")).toBe("true");
  await click(BUTTON);
  expect(host.querySelector(PANEL)).toBeNull();
});

it.each([
  ["panned onto empty canvas", { x: -2200, y: -2200, z: 1 }],
  ["between Cards at fit zoom", { x: -194, y: 188, z: 358 / 460 }],
  ["zoomed into Card a", { x: -265, y: -20, z: 2 }],
] as const)("leaves the map without a current Card when %s", async (_, camera) => {
  await act(async () => root.unmount());
  host.remove();
  saveCamera(camera, "main");
  await start();
  expect(find(".world").style.transform).toBe(cameraTransform(camera));
  expect(host.querySelector(".phone-map [data-here]")).toBeNull();
  await click(BUTTON);
  expect(host.querySelector(`${PANEL} [aria-current]`)).toBeNull();
  expect(find(".phone-map__title").textContent).toBe("3 Cards");
  await click(BUTTON);
  await drag(".canvas", -100, 0);
  expect(find(".world").style.transform).toBe(cameraTransform(panBy(camera, -100, 0)));
});

it("swipes the Board between Cards in all four directions while a Card fills the screen", async () => {
  await openCard("a");
  await drag(".canvas", -120, 0);
  expect(centered()).toBe("b");
  await drag(".canvas", 0, -120);
  expect(centered()).toBe("c");
  await drag(".canvas", 0, 120);
  expect(centered()).toBe("b");
  await drag(".canvas", 120, 0);
  expect(centered()).toBe("a");
  expect(host.querySelector(PEEK)).toBeNull();
});

it("shows where a swipe leads, ticks once when it will land, and goes back when the phone cancels it", async () => {
  await openCard("a");
  vibrate.mockClear();
  await send(".canvas", "pointerdown", 200, 300);
  await send(".canvas", "pointermove", 180, 300);
  expect(find(PEEK).textContent).toBe("b2/3");
  expect(find(PEEK).dataset.aimed).toBeUndefined();
  await send(".canvas", "pointermove", 100, 300);
  await send(".canvas", "pointermove", 90, 300);
  expect(find(PEEK).dataset.aimed).toBe("true");
  expect(vibrate).toHaveBeenCalledTimes(1);
  await send(".canvas", "pointercancel", 90, 300);
  expect(centered()).toBe("a");
  await send(".canvas", "pointerdown", 200, 300);
  await send(".canvas", "pointermove", 320, 300);
  expect(find(PEEK).textContent).toBe("No Card to the left");
  await send(".canvas", "pointerup", 320, 300);
  expect(centered()).toBe("a");
});

it("hands the Board to a second finger for pinching", async () => {
  await openCard("a");
  await send(".canvas", "pointerdown", 200, 300);
  await send(".canvas", "pointermove", 100, 300);
  await send(".canvas", "pointerdown", 300, 300, { pointerId: 2, isPrimary: false });
  expect(host.querySelector(PEEK)).toBeNull();
  await send(".canvas", "pointermove", 200, 300, { pointerId: 2, isPrimary: false });
  await send(".canvas", "pointerup", 200, 300, { pointerId: 2, isPrimary: false });
  await send(".canvas", "pointerup", 100, 300);
  expect(centered()).toBeUndefined();
});

it("still swipes after a tap selects the Card, but drags a selected shape", async () => {
  await openCard("a");
  await send(".canvas", "pointerdown", 40, 300);
  await send(".canvas", "pointerup", 40, 300);
  await send('.card[data-card-id="a"]', "pointerdown", 40, 300);
  await send('.card[data-card-id="a"]', "pointermove", 160, 300);
  await send('.card[data-card-id="a"]', "pointerup", 160, 300);
  expect(centered()).toBe("a");
  await send('.card[data-card-id="a"]', "pointerdown", 160, 300);
  await send('.card[data-card-id="a"]', "pointermove", 40, 300);
  await send('.card[data-card-id="a"]', "pointerup", 40, 300);
  expect(centered()).toBe("b");
  await openCard("a");
  const [x, y] = [(150 - 230) * (358 / 460) + 195, (100 - 170) * (358 / 460) + 320];
  await send(".canvas", "pointerdown", x, y);
  await send(".canvas", "pointerup", x, y);
  await send(".canvas", "pointerdown", x + 20, y + 20);
  await send(".canvas", "pointermove", x - 100, y + 20);
  expect(host.querySelector(PEEK)).toBeNull();
  await send(".canvas", "pointerup", x - 100, y + 20);
  expect(centered()).toBe("a");
});

it("still pans freely when no Card fills the screen", async () => {
  const before = find(".world").style.transform;
  await send(".canvas", "pointerdown", 200, 300);
  await send(".canvas", "pointermove", 100, 260);
  expect(host.querySelector(PEEK)).toBeNull();
  await send(".canvas", "pointerup", 100, 260);
  expect(find(".world").style.transform).not.toBe(before);
});

it("swipes from the button and does not also open the map", async () => {
  await openCard("a");
  await drag(BUTTON, -100, 0);
  await click(BUTTON);
  expect(centered()).toBe("b");
  expect(host.querySelector(PANEL)).toBeNull();
});

it("grows the map on a hold, follows the thumb and lands where it lifts", async () => {
  await openCard("a");
  await hold();
  expect(host.querySelector(PANEL)).not.toBeNull();
  vibrate.mockClear();
  await send(BUTTON, "pointermove", 340, 360);
  expect(find('[data-map-card="b"]').dataset.aimed).toBe("true");
  expect(find(".phone-map__title").textContent).toBe("b");
  expect(find('[data-map-card="b"] b').textContent).toBe("1");
  expect(vibrate).toHaveBeenCalledTimes(1);
  await send(BUTTON, "pointerup", 340, 360);
  expect(centered()).toBe("b");
  expect(host.querySelector(PANEL)).toBeNull();
});

it("goes back when the thumb slides off the map or the phone cancels", async () => {
  await openCard("a");
  for (const [type, x, y] of [["pointerup", 100, 650], ["pointercancel", 340, 360]] as const) {
    await hold();
    await send(BUTTON, "pointermove", 340, 360);
    expect(centered()).toBeUndefined();
    await send(BUTTON, "pointermove", x, y);
    await send(BUTTON, type, x, y);
    expect(centered()).toBe("a");
    expect(host.querySelector(PANEL)).toBeNull();
  }
});

it("keeps the map open after a hold without a slide, until a tap outside", async () => {
  await hold();
  await send(BUTTON, "pointerup", 100, 600);
  await click(BUTTON);
  expect(host.querySelector(PANEL)).not.toBeNull();
  await send(".canvas", "pointerdown", 200, 100);
  await send(".canvas", "pointerup", 200, 100);
  expect(host.querySelector(PANEL)).toBeNull();
});

it.each(["pointerup", "pointercancel"])("previews the whole Board including distant frames, then handles %s", async (release) => {
  await act(async () => root.unmount());
  host.remove();
  const frames = [{ id: "archive", name: "Archive", x: 2000, y: 20, w: 450, h: 350 }];
  vi.stubGlobal("fetch", async () => Response.json({ seq: 1, cards, frames }));
  await start();
  await openCard("a");
  const before = find(".world").style.transform;
  await hold();
  await send(BUTTON, "pointermove", 340, 360);
  expect(find('[data-map-card="b"]').dataset.aimed).toBe("true");
  await send(BUTTON, "pointermove", 320, 320);
  expect(find(".phone-map__all").dataset.aimed).toBe("true");
  const preview = find(".world").style.transform;
  expect(preview).toContain(`scale(${358 / 2450})`);
  await send(BUTTON, release, 320, 320);
  expect(find(".world").style.transform).toBe(release === "pointerup" ? preview : before);
  expect(host.querySelector(PANEL)).toBeNull();
});

it("is a plain Fit button on a Board with one Card", async () => {
  await act(async () => root.unmount());
  host.remove();
  cards = [card("a", 0, 0)];
  await start();
  expect(find(BUTTON).getAttribute("aria-label")).toBe("Fit board");
  await click(BUTTON);
  expect(host.querySelector(PANEL)).toBeNull();
  expect(centered()).toBe("a");
});
