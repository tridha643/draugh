// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { partOnCard, readablePart, wrapPenText } from "./penExplain";
import { cardElement } from "../primitives/penNote";

it("breaks a note into lines that fit the Card and cuts a word that can't", () => {
  expect(wrapPenText("We only charge here,\n after the seat is held.", 20)).toEqual(["We only charge here,", "after the seat is", "held."]);
  expect(wrapPenText("a".repeat(30), 20)).toEqual([`${"a".repeat(19)}…`]);
});

it("waits for a Card that reaches the page after the note is asked for", async () => {
  const world = document.body.appendChild(document.createElement("div"));
  const found = cardElement(world, "copy");
  await new Promise(requestAnimationFrame);
  world.innerHTML = '<div class="card" data-card-id="copy"></div>';
  expect(await found).toBe(world.firstElementChild);
});

it("shows a readable part of a tall Card that ends at the circled element", () => {
  const tall = { x: 100, y: 50, w: 640, h: 1400 };
  const desktop = { w: 1280, h: 720 };
  expect(readablePart(tall, desktop, 1, { x: 20, y: 700, w: 80, h: 30 })).toEqual({ x: 100, y: 420, w: 640, h: 360 });
  expect(readablePart(tall, desktop, 1, { x: 20, y: 80, w: 80, h: 30 })).toEqual({ x: 100, y: 50, w: 640, h: 110 });
  expect(readablePart(tall, desktop, 0.2, null)).toEqual({ x: 100, y: 850, w: 640, h: 600 });
});

it("shows the part of a wide Card around the circled element, or its left side where the note starts", () => {
  const wide = { x: 0, y: 0, w: 2000, h: 300 };
  const phone = { w: 390, h: 844 };
  expect(readablePart(wide, phone, 1, { x: 980, y: 0, w: 40, h: 40 })).toMatchObject({ x: 835, w: 330 });
  expect(readablePart(wide, phone, 1, { x: 1950, y: 0, w: 40, h: 40 })).toMatchObject({ x: 1670, w: 330 });
  expect(readablePart(wide, phone, 1, null)).toMatchObject({ x: 0, w: 330 });
});

it("circles only the part of an element that shows on its Card", () => {
  const card = { w: 400, h: 240 };
  expect(partOnCard({ x: 10, y: 200, w: 100, h: 90 }, card)).toEqual({ x: 10, y: 200, w: 100, h: 40 });
  expect(partOnCard({ x: 10, y: 1012, w: 100, h: 20 }, card)).toBeNull();
  expect(partOnCard({ x: 0, y: 0, w: 0, h: 0 }, card)).toBeNull();
});
