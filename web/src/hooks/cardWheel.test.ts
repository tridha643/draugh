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
    scrollTop: { get: () => top, set: (next: number) => (top = Math.trunc(next)) },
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
  const wheel = (target: HTMLElement, deltaY: number, wait = 16): boolean => {
    now += wait;
    let scrolledCard = false;
    target.addEventListener("wheel", (event) => (scrolledCard = onWheel(event)), { once: true });
    const event = new WheelEvent("wheel", { deltaY, bubbles: true });
    Object.defineProperty(event, "timeStamp", { value: now });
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

  it("keeps scrolling a Card whose id is canvas", () => {
    const { reader, wheel } = mountTraceCard(1, "canvas");
    expect([wheel(reader, 10), wheel(reader, 10)]).toEqual([true, true]);
    expect(reader.scrollTop).toBe(20);
  });
});
