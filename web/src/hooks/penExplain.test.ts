// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { wrapPenText } from "./penExplain";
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
