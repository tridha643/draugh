// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { createDomJournal } from "../engine/gesture";
import type { Board, InkShape } from "../types";
import { createMoveSession, type CreateMoveSessionInput } from "./moveSession";

const sectionAnchor = { selector: "body", offsetX: 0, offsetY: 0, fallbackDocX: 0, fallbackDocY: 0 };
const ink: InkShape[] = [
  { id: "line", seed: 1, kind: "line", x1: 600, y1: 600, x2: 700, y2: 650 },
  { id: "line2", seed: 1, kind: "line", x1: 600, y1: 700, x2: 700, y2: 750 },
  { id: "rect", seed: 1, kind: "rect", x1: 900, y1: 100, x2: 960, y2: 140 },
  { id: "label", seed: 1, kind: "text", text: "Hi", x: 900, y: 300, size: 16 },
  { id: "blank", seed: 1, kind: "text", text: "  ", x: 900, y: 400, size: 16 },
  { id: "pinned", seed: 1, kind: "rect", x1: 20, y1: 20, x2: 60, y2: 60, cardId: "a", sectionAnchor },
  { id: "loose", seed: 1, kind: "rect", x1: 300, y1: 500, x2: 340, y2: 540 },
  {
    id: "wire", seed: 1, kind: "arrow", x1: 200, y1: 50, x2: 500, y2: 50,
    startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
    endBinding: { targetKind: "card", targetId: "b", anchor: "w" },
  },
];
const board: Board = {
  cards: [
    { id: "a", kind: "md", title: "A", rev: 1, order: 0, frame: { x: 0, y: 0, w: 200, h: 100 } },
    { id: "b", kind: "md", title: "B", rev: 1, order: 1, frame: { x: 500, y: 0, w: 200, h: 100 } },
    { id: "c", kind: "md", title: "C", rev: 1, order: 2, frame: { x: 0, y: 300, w: 100, h: 100 } },
  ],
  frames: [{ id: "f", name: "F", x: 1200, y: 0, w: 300, h: 300 }],
  ink,
  marks: [
    { id: "m-card", label: "#1", cardId: "a", status: "open", note: { text: "on a", dx: 10, dy: 0 } },
    { id: "m-line", label: "#2", cardId: null, targetRef: { kind: "shape", id: "line" }, status: "open", note: { text: "on line", dx: 0, dy: 0 } },
    { id: "m-done", label: "#3", cardId: "a", status: "resolved", note: { text: "done", dx: 0, dy: 0 } },
  ],
  edges: [{ id: "a->b", from: "a", to: "b" }],
  seq: 1,
};

function worldEl(): HTMLElement {
  const world = document.createElement("div");
  world.innerHTML = `
    <div class="card" data-card-id="a"></div>
    <div class="card" data-card-id="b"></div>
    <svg>
      <g data-card-ink-group="a"></g>
      <g data-edge-id="a->b"><path data-edge-shaft></path></g>
      ${ink.map((shape) => `<path data-ink-id="${shape.id}"></path>`).join("")}
      <path data-leader-mark="m-card"></path>
    </svg>
    <div class="mark-note" data-mark-id="m-card"></div>
    <div class="mark-note" data-mark-id="m-line"></div>`;
  return world;
}

const tag = (el: Element | null): string | null =>
  el === null
    ? null
    : (el.getAttribute("data-ink-id") ?? el.getAttribute("data-card-ink-group") ?? el.getAttribute("data-card-id") ?? el.getAttribute("data-mark-id") ?? el.tagName);

function summarize(input: Partial<CreateMoveSessionInput>) {
  const world = input.world === undefined ? worldEl() : input.world;
  const session = createMoveSession({
    world,
    journal: createDomJournal(),
    present: board,
    anchorLayouts: new Map(),
    cardIds: new Set(),
    ...input,
  });
  if (!session) return null;
  const styles = world
    ? Array.from(world.querySelectorAll<HTMLElement>(".card"), (el) => `${tag(el)} ${el.getAttribute("style") ?? ""}`)
    : [];
  return {
    order: session.base.cards.map((c) => c.id),
    movingBounds: session.movingBounds,
    targets: Array.from(session.snapIndex.xs).filter((_, i) => i % 3 === 0),
    cards: session.cards.map((c) => [c.id, tag(c.el), c.base.x]),
    styles,
    notes: session.notes.map((n) => [n.mark.id, tag(n.el), tag(n.leaderEl)]),
    edges: session.edges.map((e) => [e.edge.id, e.fromMoved, e.toMoved]),
    ink: session.ink.map(tag),
    carryRig: session.carryRig,
    follow: session.follow && {
      loneLine: session.follow.loneLine?.id ?? null,
      followers: session.follow.followers.map((f) => f.id),
      hidden: session.follow.hiddenEls.map(tag),
      pinned: session.follow.pinnedNotes.map((n) => n.mark.id),
    },
  };
}

it("starts no move session without a world or anything to move", () => {
  expect(summarize({ world: null, cardIds: new Set(["a"]) })).toBeNull();
  expect(summarize({})).toBeNull();
  expect(summarize({ cardIds: new Set(["missing"]) })).toBeNull();
});

it("raises and binds moving cards, carries their ink, and snaps to what stays put", () => {
  expect(summarize({ cardIds: new Set(["a", "c"]), inkIds: new Set(["pinned", "loose"]), carryRig: true })).toMatchInlineSnapshot(`
    {
      "cards": [
        [
          "a",
          "a",
          0,
        ],
      ],
      "carryRig": true,
      "edges": [
        [
          "a->b",
          true,
          false,
        ],
      ],
      "follow": {
        "followers": [
          "wire",
        ],
        "hidden": [
          "wire",
        ],
        "loneLine": null,
        "pinned": [],
      },
      "ink": [
        "a",
        "loose",
      ],
      "movingBounds": {
        "h": 540,
        "w": 340,
        "x": 0,
        "y": 0,
      },
      "notes": [
        [
          "m-card",
          "m-card",
          "path",
        ],
      ],
      "order": [
        "a",
        "b",
        "c",
      ],
      "styles": [
        "a z-index: 2; will-change: transform;",
        "b ",
      ],
      "targets": [
        500,
        1200,
        900,
        900,
        210,
        700,
      ],
    }
  `);
});

it("drags a lone line through the draft so its ends can snap", () => {
  expect(summarize({ inkIds: new Set(["line"]) })).toMatchInlineSnapshot(`
    {
      "cards": [],
      "carryRig": false,
      "edges": [],
      "follow": {
        "followers": [],
        "hidden": [
          "line",
        ],
        "loneLine": "line",
        "pinned": [
          "m-line",
        ],
      },
      "ink": [],
      "movingBounds": {
        "h": 50,
        "w": 100,
        "x": 600,
        "y": 600,
      },
      "notes": [],
      "order": [
        "a",
        "b",
        "c",
      ],
      "styles": [
        "a ",
        "b ",
      ],
      "targets": [
        0,
        500,
        0,
        1200,
        900,
        900,
        0,
        300,
        210,
        700,
      ],
    }
  `);
});

it("moves two lines on CSS transforms and can skip followers", () => {
  expect(summarize({ inkIds: new Set(["line", "line2"]) })).toMatchInlineSnapshot(`
    {
      "cards": [],
      "carryRig": false,
      "edges": [],
      "follow": null,
      "ink": [
        "line",
        "line2",
      ],
      "movingBounds": {
        "h": 150,
        "w": 100,
        "x": 600,
        "y": 600,
      },
      "notes": [
        [
          "m-line",
          "m-line",
          null,
        ],
      ],
      "order": [
        "a",
        "b",
        "c",
      ],
      "styles": [
        "a ",
        "b ",
      ],
      "targets": [
        0,
        500,
        0,
        1200,
        900,
        900,
        0,
        300,
        210,
        700,
      ],
    }
  `);
  expect(summarize({ cardIds: new Set(["b"]), follow: false })).toMatchInlineSnapshot(`
    {
      "cards": [
        [
          "b",
          "b",
          500,
        ],
      ],
      "carryRig": false,
      "edges": [
        [
          "a->b",
          false,
          true,
        ],
      ],
      "follow": null,
      "ink": [],
      "movingBounds": {
        "h": 100,
        "w": 200,
        "x": 500,
        "y": 0,
      },
      "notes": [],
      "order": [
        "a",
        "b",
        "c",
      ],
      "styles": [
        "a ",
        "b z-index: 3; will-change: transform;",
      ],
      "targets": [
        0,
        0,
        1200,
        900,
        900,
        0,
        300,
        210,
        700,
      ],
    }
  `);
});
