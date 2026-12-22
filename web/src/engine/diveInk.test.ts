import { describe, expect, it } from "vitest";
import type { Card, InkPoint } from "../types";
import { boxTransform, canDiveInk, containBox, diveImageStroke, diveKeyAction, diveStroke, liveDiveId } from "./diveInk";
import { inkShapeBounds } from "./riggingGeometry";
import { anchorKey, resolveAnchoredShape, resolveShapeForDeepDive } from "./sectionAnchor";

const card = (id: string, kind: Card["kind"] = "html"): Card => ({ id, kind, title: id, order: 0, url: `/s/${id}`, frame: { x: 1000, y: 500, w: 480, h: 320 }, rev: 1 });
const key = (over: Partial<Parameters<typeof diveKeyAction>[0]>) => ({ key: "", altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...over });

describe("Deep Dive and deleted cards", () => {
  it("shows the card only while it is on the board", () => {
    const cards = [card("hero"), card("pricing")];
    expect(liveDiveId("hero", cards)).toBe("hero");
    expect(liveDiveId(null, cards)).toBeNull();
  });

  it("closes the moment its card is deleted, locally or over live sync", () => {
    expect(liveDiveId("hero", [card("pricing")])).toBeNull();
    expect(liveDiveId("hero", [])).toBeNull();
  });
});

describe("Deep Dive keys", () => {
  it("steps between cards on Left / Right and the brackets", () => {
    expect(diveKeyAction(key({ key: "ArrowLeft" }), false)).toBe("prev");
    expect(diveKeyAction(key({ key: "[" }), false)).toBe("prev");
    expect(diveKeyAction(key({ key: "ArrowRight" }), false)).toBe("next");
    expect(diveKeyAction(key({ key: "]" }), false)).toBe("next");
  });

  it("leaves every key to a text field or an open menu", () => {
    for (const k of ["ArrowLeft", "ArrowRight", "[", "]", "ArrowUp", "ArrowDown"]) expect(diveKeyAction(key({ key: k }), true)).toBeNull();
    expect(diveKeyAction(key({ key: "z", metaKey: true }), true)).toBeNull();
    expect(diveKeyAction(key({ key: "ArrowLeft", altKey: true }), true)).toBeNull();
  });

  it("scrolls the artifact on Up / Down and keeps tree moves and Back on Alt", () => {
    expect(diveKeyAction(key({ key: "ArrowUp" }), false)).toBe("scroll-up");
    expect(diveKeyAction(key({ key: "ArrowDown" }), false)).toBe("scroll-down");
    expect(diveKeyAction(key({ key: "ArrowUp", altKey: true }), false)).toBe("parent");
    expect(diveKeyAction(key({ key: "ArrowDown", altKey: true }), false)).toBe("child");
    expect(diveKeyAction(key({ key: "ArrowLeft", altKey: true }), false)).toBe("back");
    expect(diveKeyAction(key({ key: "ArrowRight", altKey: true }), false)).toBeNull();
  });

  it("undoes a stroke on Cmd/Ctrl+Z and leaves other browser chords alone", () => {
    expect(diveKeyAction(key({ key: "z", metaKey: true }), false)).toBe("undo");
    expect(diveKeyAction(key({ key: "Z", ctrlKey: true }), false)).toBe("undo");
    expect(diveKeyAction(key({ key: "z", metaKey: true, shiftKey: true }), false)).toBeNull();
    expect(diveKeyAction(key({ key: "z", metaKey: true, altKey: true }), false)).toBeNull();
    expect(diveKeyAction(key({ key: "ArrowLeft", metaKey: true }), false)).toBeNull();
    expect(diveKeyAction(key({ key: "]", ctrlKey: true }), false)).toBeNull();
    expect(diveKeyAction(key({ key: "a" }), false)).toBeNull();
  });
});

describe("Deep Dive red pen", () => {
  const points: InkPoint[] = [
    [100, 240, 0.5],
    [180, 300, 0.5],
  ];

  it("takes ink on live documents and images, not on readers that cannot place it", () => {
    expect(canDiveInk(card("a", "html"))).toBe(true);
    expect(canDiveInk(card("a", "image"))).toBe(true);
    expect(canDiveInk(card("a", "x-post"))).toBe(false);
    expect(canDiveInk(card("a", "trace"))).toBe(false);
  });

  it("stores a stroke as board ink on its card, pinned to the document at the scroll it was drawn at", () => {
    const stroke = diveStroke(card("hero"), points, 600, "ink-1", 7, 5);
    expect(stroke).toMatchObject({ id: "ink-1", seed: 7, kind: "stroke", size: 5, cardId: "hero" });
    expect(inkShapeBounds(stroke)).toMatchObject({ x: 1100, y: 740 });
    expect(stroke.sectionAnchor).toMatchObject({ selector: "body", fallbackDocX: 100, fallbackDocY: 840 });
  });

  it("redraws exactly where it was drawn, and rides the content when Deep Dive scrolls", () => {
    const stroke = diveStroke(card("hero"), points, 600, "ink-1", 7, 5);
    const drawn = resolveShapeForDeepDive(stroke, { scrollTop: 600, rects: {} });
    expect(drawn && inkShapeBounds(drawn)).toMatchObject({ x: 100, y: 240 });
    const scrolled = resolveShapeForDeepDive(stroke, { scrollTop: 700, rects: {} });
    expect(scrolled && inkShapeBounds(scrolled)).toMatchObject({ x: 100, y: 140 });
  });

  it("lands on the same spot of the board card once Deep Dive closes", () => {
    const hero = card("hero");
    const stroke = diveStroke(hero, points, 600, "ink-1", 7, 5);
    const atTop = resolveAnchoredShape(stroke, hero.frame, { scrollTop: 0, rects: {} });
    expect(inkShapeBounds(atTop.shape)).toMatchObject({ x: 1100, y: 1340 });
    expect(atTop.visible).toBe(false);
    const scrolledTo = resolveAnchoredShape(stroke, hero.frame, { scrollTop: 600, rects: {} });
    expect(inkShapeBounds(scrolledTo.shape)).toMatchObject({ x: 1100, y: 740 });
    expect(scrolledTo.visible).toBe(true);
    const anchor = stroke.sectionAnchor;
    const reflowed = anchor && resolveAnchoredShape(stroke, hero.frame, { scrollTop: 0, rects: { [anchorKey(anchor)]: { x: 0, y: -620, w: 480, h: 2000 } } });
    expect(reflowed && inkShapeBounds(reflowed.shape)).toMatchObject({ x: 1100, y: 720 });
  });

  it("leaves a stroke on a card with no live document unpinned", () => {
    expect(diveStroke(card("pic", "image"), points, 0, "ink-2", 1, 5).sectionAnchor).toBeUndefined();
  });
});

describe("Deep Dive image ink", () => {
  it("finds the painted picture inside a contain box", () => {
    expect(containBox({ x: 0, y: 0, w: 400, h: 400 }, { w: 800, h: 400 })).toEqual({ x: 0, y: 100, w: 400, h: 200 });
    expect(containBox({ x: 10, y: 20, w: 400, h: 200 }, { w: 100, h: 200 })).toEqual({ x: 160, y: 20, w: 100, h: 200 });
  });

  it("keeps the box as is until the picture and the box have a size", () => {
    const box = { x: 5, y: 6, w: 400, h: 300 };
    expect(containBox(box, { w: 0, h: 100 })).toBe(box);
    expect(containBox(box, { w: 100, h: 0 })).toBe(box);
    expect(containBox({ ...box, w: 0 }, { w: 100, h: 100 })).toMatchObject({ w: 0 });
    expect(containBox({ ...box, h: 0 }, { w: 100, h: 100 })).toMatchObject({ h: 0 });
  });

  it("marks the same pixels of the picture at Deep Dive size and at card size, both ways", () => {
    const dive = { x: 200, y: 50, w: 800, h: 400 };
    const world = { x: 3000, y: 1000, w: 400, h: 200 };
    const stroke = diveImageStroke("pic", [[600, 250, 0.5], [1000, 450, 0.7]], dive, world, "ink-3", 9, 5);
    expect(stroke).toMatchObject({ id: "ink-3", seed: 9, kind: "stroke", cardId: "pic", size: 2.5 });
    expect(stroke.kind === "stroke" && stroke.points).toEqual([[3200, 1100, 0.5], [3400, 1200, 0.7]]);
    expect(boxTransform(world, dive)).toBe("translate(-5800 -1950) scale(2)");
  });
});
