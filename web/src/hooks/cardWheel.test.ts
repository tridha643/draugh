// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { WHEEL_LOCK_MS } from "../engine/wheelTarget";
import { createCardWheel } from "./cardWheel";

afterEach(() => document.body.replaceChildren());

function makeScrollable(el: HTMLElement, max: number): HTMLElement {
  let top = 0;
  Object.defineProperties(el, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 100 + max },
    // why: Safari keeps only whole pixels.
    scrollTop: { get: () => top, set: (next: number) => { top = Math.trunc(next); } },
  });
  return el;
}

function mountTraceCard(zoom: number, id = "trace") {
  document.body.innerHTML = `
    <div class="card" data-card-id="${id}" data-selected>
      <div class="trace-card__scroll"><pre class="trace-step__detail"></pre></div>
    </div>`;
  const reader = makeScrollable(document.querySelector<HTMLElement>(".trace-card__scroll")!, 300);
  const detail = makeScrollable(document.querySelector<HTMLElement>(".trace-step__detail")!, 50);
  const onWheel = createCardWheel(
    { current: { x: 0, y: 0, z: zoom } },
    { current: { left: 0, top: 0, width: 800, height: 600 } },
  );
  let now = 1000;
  const wheel = (target: HTMLElement, deltaY: number, wait = 16, clientX = 0): boolean => {
    now += wait;
    let scrolledCard = false;
    target.addEventListener("wheel", (event) => (scrolledCard = onWheel(event)), { once: true });
    const event = new WheelEvent("wheel", { deltaY, bubbles: true });
    Object.defineProperties(event, { timeStamp: { value: now }, clientX: { value: clientX }, clientY: { value: 0 } });
    target.dispatchEvent(event);
    return scrolledCard;
  };
  return { reader, detail, wheel };
}

describe("createCardWheel", () => {
  it("scrolls a zoomed-in reader the same distance both ways on slow wheel steps", () => {
    const { reader, wheel } = mountTraceCard(2);
    for (let i = 0; i < 20; i++) wheel(reader, 1);
    expect(reader.scrollTop).toBe(10);
    for (let i = 0; i < 10; i++) wheel(reader, -1);
    expect(reader.scrollTop).toBe(5);
  });

  it("scrolls an open trace step to its end, then the Card, then the Board, one gesture each", () => {
    const { reader, detail, wheel } = mountTraceCard(1);
    const nextGesture = WHEEL_LOCK_MS + 1;
    expect(wheel(detail, 40)).toBe(true);
    expect(wheel(detail, 40)).toBe(true);
    expect([detail.scrollTop, reader.scrollTop]).toEqual([50, 0]);
    expect(wheel(detail, 400, nextGesture)).toBe(true);
    expect(wheel(detail, 40)).toBe(true);
    expect([detail.scrollTop, reader.scrollTop]).toEqual([50, 300]);
    expect(wheel(detail, 40, nextGesture)).toBe(false);
  });

  it("scrolls the Card again when the open trace step closes mid-gesture", () => {
    const { reader, detail, wheel } = mountTraceCard(1);
    wheel(detail, 30);
    detail.remove();
    expect(wheel(reader, 30, 112)).toBe(true);
    expect([detail.scrollTop, reader.scrollTop]).toEqual([30, 30]);
  });

  it("keeps a Board pan's momentum, then gives a new swipe to the selected Card", () => {
    const { reader, wheel } = mountTraceCard(1);
    for (const deltaY of [30, 12, 3, 1]) expect(wheel(document.body, deltaY)).toBe(false);
    for (const deltaY of [1, 1]) expect(wheel(reader, deltaY, 90)).toBe(false);
    expect(wheel(reader, 2, 100)).toBe(false);
    expect(wheel(reader, 9)).toBe(true);
    expect(wheel(reader, 20)).toBe(true);
    expect(reader.scrollTop).toBe(29);
  });

  it.each([
    [100, [20, 20, 20]],
    [300, [20, 20, 20]],
    [100, [45, 45, 45]],
    [100, [6, 8, 10, 12]],
  ] as const)("routes every step of a new swipe after a fading pan and a %d ms pause (%j)", (gap, steps) => {
    const { reader, wheel } = mountTraceCard(1);
    for (const dy of [30, 12, 3, 1]) wheel(document.body, dy);
    steps.forEach((dy, i) => expect(wheel(reader, dy, i === 0 ? gap : 16)).toBe(true));
    expect(reader.scrollTop).toBe(steps.reduce<number>((sum, dy) => sum + dy, 0));
  });

  it.each([
    { pan: [10, 10, 10] },
    { pan: [12, 9, 6, 3, 2] },
    { pan: [2, 2, 1, 1, 1] },
  ])("keeps a Board pan $pan on the Board when fingers pause and reverse over a selected Card", ({ pan }) => {
    const { reader, wheel } = mountTraceCard(1);
    reader.scrollTop = 150;
    for (const dy of pan) wheel(document.body, dy);
    expect(wheel(reader, -1, 200)).toBe(false);
    for (const dy of [-3, -9, -14]) expect(wheel(reader, dy)).toBe(false);
    expect(reader.scrollTop).toBe(150);
  });

  it.each([1, 6])("lets a new swipe interrupt a %d px pan after the pointer moves to a Card", (last) => {
    const { reader, wheel } = mountTraceCard(1);
    for (const dy of [12, 9, 7, last]) wheel(document.body, dy);
    expect(wheel(reader, 20, 54, 150)).toBe(true);
    expect(reader.scrollTop).toBe(20);
  });

  it("keeps coasting through a pointer move without a new swipe", () => {
    const { reader, wheel } = mountTraceCard(1);
    wheel(document.body, 6);
    expect(wheel(reader, 5, 54, 150)).toBe(false);
    expect(wheel(reader, 2, 16, 150)).toBe(false);
  });

  it("accepts a strong new swipe in reverse at the same pointer position", () => {
    const { reader, wheel } = mountTraceCard(1);
    reader.scrollTop = 150;
    for (const dy of [12, 3, 1, 1]) wheel(document.body, dy);
    expect(wheel(reader, -20, 130)).toBe(true);
    expect(reader.scrollTop).toBe(130);
  });

  it("keeps scrolling a Card whose id is canvas", () => {
    const { reader, wheel } = mountTraceCard(1, "canvas");
    expect([wheel(reader, 10), wheel(reader, 10)]).toEqual([true, true]);
    expect(reader.scrollTop).toBe(20);
  });
});
