// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GEO_KINDS } from "../../../src/domain/geo";
import { App } from "../App";
import { MORE_SHAPES } from "../engine/moreShapes";
import { saveCamera } from "../engine/savedCamera";
import { ToastStore } from "../engine/toasts";
import { savedCanvas } from "../testCanvas";

type SavedShape = Readonly<Record<string, unknown>> & { readonly id: string };

let root: Root;
let host: HTMLElement;
let server: { seq: number; cards: never[]; frames: never[]; edges: never[]; ink: SavedShape[] };

const find = (selector: string): HTMLElement => {
  const found = host.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
const point = (type: string, x: number, y: number, init: PointerEventInit = {}, target = ".canvas") =>
  flushSync(() => find(target).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y, ...init })));
const paint = () => new Promise((painted) => requestAnimationFrame(painted));
let onSave: (() => void) | null = null;
const flushSave = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  onSave = resolve;
  window.dispatchEvent(new Event("pagehide"));
  await promise;
};
async function drag(from: readonly [number, number], to: readonly [number, number], init: PointerEventInit = {}, target?: string): Promise<void> {
  point("pointerdown", ...from, init, target);
  point("pointermove", ...to, init);
  await paint();
  point("pointerup", ...to, init);
}
const press = (key: string) => flushSync(() => (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const focused = () => document.activeElement?.getAttribute("data-action");
async function openPicker(): Promise<void> {
  flushSync(() => find("[data-overflow-toggle] button").click());
  await vi.waitFor(() => find(".more-shapes"));
}
async function pick(kind: string): Promise<void> {
  await openPicker();
  flushSync(() => find(`.more-shapes [data-action="${kind}"]`).click());
}
async function mount(): Promise<void> {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root.render(createElement(App, { boardId: "main", toasts: new ToastStore() })));
  await vi.waitFor(() => find('.app [aria-label="Tools"]'));
  const canvas = find(".canvas");
  canvas.setPointerCapture = () => undefined;
  canvas.hasPointerCapture = () => false;
}
const unmount = () => {
  flushSync(() => root.unmount());
  host.remove();
};

beforeEach(async () => {
  onSave = null;
  server = { seq: 1, cards: [], frames: [], edges: [], ink: [] };
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("EventSource", undefined);
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method === "PUT") {
      server = { ...server, ...savedCanvas(server, JSON.parse(String(init.body))) };
      const done = onSave;
      onSave = null;
      done?.();
    }
    return Response.json(server);
  });
  saveCamera({ x: 0, y: 0, z: 1 }, "main");
  await mount();
});
afterEach(() => {
  unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("More shapes", () => {
  it("offers every outline that no other tool names, each with a label", async () => {
    expect([...MORE_SHAPES].sort()).toEqual(GEO_KINDS.filter((kind) => kind !== "oval" && kind !== "note").sort());
    await openPicker();
    const cells = [...host.querySelectorAll<HTMLElement>(".more-shapes button")];
    expect(cells.map((cell) => cell.dataset.action)).toEqual(MORE_SHAPES);
    expect(new Set(cells.map((cell) => cell.getAttribute("aria-label"))).size).toBe(MORE_SHAPES.length);
    expect(new Set(cells.map((cell) => cell.querySelector("path")?.getAttribute("d"))).size).toBe(MORE_SHAPES.length);
  });

  it.each(["triangle", "star", "hexagon", "cloud"])("draws, selects, resizes, reloads and erases a %s", async (kind) => {
    await pick(kind);
    expect(find(".canvas").dataset.tool).toBe(kind);
    await drag([300, 200], [420, 300]);
    expect(find(".canvas").dataset.tool).toBe("select");
    await flushSave();
    expect(server.ink).toMatchObject([{ kind, x1: 300, y1: 200, x2: 420, y2: 300 }]);
    await vi.waitFor(() => find('[data-rig-handle="se"]'));
    await drag([420, 300], [480, 360], {}, '[data-rig-handle="se"]');
    await flushSave();
    expect(server.ink).toMatchObject([{ kind, x1: 300, y1: 200, x2: 480, y2: 360 }]);
    unmount();
    await mount();
    await vi.waitFor(() => find(`[data-ink-kind="${kind}"]`));
    press("e");
    await drag([250, 280], [530, 280]);
    await flushSave();
    expect(server.ink).toEqual([]);
  });

  it("draws every shape as its own kind", async () => {
    for (const [i, kind] of MORE_SHAPES.entries()) {
      await pick(kind);
      await drag([20 + i * 50, 200], [60 + i * 50, 240]);
    }
    await flushSave();
    expect(server.ink.map((shape) => shape.kind)).toEqual(MORE_SHAPES);
  });

  it("fills a new shape while Alt is held", async () => {
    await pick("hexagon");
    await drag([300, 200], [420, 300], { altKey: true });
    await flushSave();
    expect(server.ink).toMatchObject([{ kind: "hexagon", fillStyle: "hachure" }]);
  });

  it("moves through the grid by row and column and leaves it from the edges", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return Math.floor(MORE_SHAPES.findIndex((kind) => kind === this.dataset.action) / 8);
    });
    await openPicker();
    find('[data-action="triangle"]').focus();
    press("ArrowLeft");
    expect(focused()).toBe("triangle");
    press("ArrowRight");
    expect(focused()).toBe(MORE_SHAPES[1]);
    press("ArrowDown");
    expect(focused()).toBe(MORE_SHAPES[9]);
    press("ArrowUp");
    expect(focused()).toBe(MORE_SHAPES[1]);
    press("ArrowUp");
    expect(focused()).toBe("lasso");
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    expect(focused()).toBe("image");
    press("ArrowUp");
    expect(focused()).toBe(MORE_SHAPES.at(-1));
  });

  it("marks the armed shape and starts the menu on it", async () => {
    await pick("cloud");
    expect(find("[data-armed-tool] button").getAttribute("aria-label")).toBe("Cloud armed");
    await openPicker();
    expect(focused()).toBe("cloud");
    expect(find('[data-action="cloud"]').getAttribute("aria-checked")).toBe("true");
    press("Escape");
    expect(host.querySelector(".more-shapes")).toBeNull();
  });
});
