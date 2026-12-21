import { expect, it } from "vitest";
import { GEO_KINDS } from "../../../src/domain/geo";
import { MAX_CANVAS_SHAPES } from "../../../src/domain/limits";
import type { Board } from "../types";
import { exportTldr } from "./tldrExport";
import { importTldr } from "./tldrImport";

const empty: Board = { cards: [], edges: [], marks: [], ink: [], frames: [], seq: 0 };
const frame = { id: "f", name: "Example", x: 100, y: 50, w: 600, h: 400 };
const base = { id: "s", seed: 12, x1: 140, y1: 100, x2: 340, y2: 300 };
const page = { id: "page:p", typeName: "page", index: "a1" };
const record = {
  typeName: "shape",
  id: "shape:r",
  parentId: page.id,
  x: 30,
  y: 40,
  type: "geo",
  props: { geo: "rectangle", w: 80, h: 70 },
};
const file = (...records: unknown[]) =>
  JSON.stringify({
    tldrawFileFormatVersion: 1,
    schema: { schemaVersion: 2, sequences: {} },
    records: [page, ...records],
  });

it("exports flow as native dashes and restores the motion on import", () => {
  const { json, warnings } = exportTldr({ ...empty, ink: [{ ...base, kind: "arrow", strokeStyle: "flow" }] });
  expect(warnings).toContain("Flow arrows appear dashed in tldraw");
  expect(JSON.parse(json).records).toContainEqual(expect.objectContaining({
    type: "arrow", props: expect.objectContaining({ dash: "dashed" }),
  }));
  expect(importTldr(empty, json, "added").next.ink[0]).toMatchObject({ kind: "arrow", strokeStyle: "flow" });
});

it("writes real documents with frames, groups, normalized bindings and native point records", () => {
  const board: Board = {
    ...empty,
    frames: [frame],
    ink: [
      {
        ...base,
        kind: "hexagon",
        strokeStyle: "dotted",
        fillStyle: "lined-fill",
        color: "#4465e9",
        locked: true,
        parentId: "f",
        groupId: "grp",
      },
      {
        id: "t",
        seed: 3,
        kind: "text",
        x: 220,
        y: 150,
        text: "Hello\nWorld",
        fontFamily: "serif",
        size: 18,
        richText: [
          { text: "Hello", bold: true },
          { text: "\nWorld", italic: true },
        ],
        parentId: "f",
        groupId: "grp",
      },
      {
        ...base,
        id: "a",
        kind: "arrow",
        strokeStyle: "dashed",
        arrowheadStart: "diamond",
        arrowheadEnd: "dot",
        startBinding: { targetId: "s", targetKind: "shape", anchor: "se" },
        routing: "elbow",
      },
      {
        ...base,
        id: "l",
        kind: "line",
        spline: "cubic",
        waypoints: [
          { x: 170, y: 110 },
          { x: 250, y: 125 },
        ],
      },
      {
        id: "hi",
        seed: 3,
        kind: "stroke",
        highlighter: true,
        points: [
          [30, 40, 0.5],
          [60, 80, 0.75],
        ],
        size: 22,
      },
    ],
  };
  const { json, warnings } = exportTldr(board);
  expect(warnings).toEqual([]);
  const data = JSON.parse(json);
  expect(data).toMatchObject({
    tldrawFileFormatVersion: 1,
    schema: { schemaVersion: 2, sequences: { "com.tldraw.shape.geo": 14 } },
  });
  expect(data.records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ typeName: "document", id: "document:document" }),
      expect.objectContaining({
        type: "geo",
        x: 40,
        y: 50,
        isLocked: true,
        props: expect.objectContaining({ geo: "hexagon", fill: "lined-fill", color: "blue", dash: "dotted" }),
      }),
      expect.objectContaining({
        typeName: "binding",
        props: expect.objectContaining({ terminal: "start", normalizedAnchor: { x: 1, y: 1 } }),
      }),
      expect.objectContaining({
        type: "highlight",
        props: expect.objectContaining({
          segments: [
            {
              type: "free",
              points: [
                { x: 0, y: 0, z: 0.5 },
                { x: 30, y: 40, z: 0.75 },
              ],
            },
          ],
        }),
      }),
    ]),
  );
  const { next } = importTldr(empty, json, "added");
  expect(next.frames[0]).toMatchObject({ ...frame, id: expect.any(String) });
  const hex = next.ink[0]!;
  expect(hex).toMatchObject({
    parentId: next.frames[0]!.id,
    kind: "hexagon",
    groupId: expect.any(String),
    locked: true,
    color: "#4465e9",
    strokeStyle: "dotted",
    fillStyle: "lined-fill",
    x1: 140,
    y1: 100,
  });
  expect(next.ink[1]).toMatchObject({
    kind: "text",
    text: "Hello\nWorld",
    groupId: hex.groupId,
    fontFamily: "serif",
    size: 18,
    richText: [{ text: "Hello", bold: true }, { text: "\n" }, { text: "World", italic: true }],
  });
  expect(next.ink[2]).toMatchObject({
    kind: "arrow",
    arrowheadStart: "diamond",
    arrowheadEnd: "dot",
    routing: "elbow",
    startBinding: { targetId: hex.id, anchor: "se" },
  });
  expect(next.ink[3]).toMatchObject({
    kind: "line",
    spline: "cubic",
    waypoints: [
      { x: 170, y: 110 },
      { x: 250, y: 125 },
    ],
  });
  expect(next.ink[4]).toMatchObject({
    kind: "stroke",
    highlighter: true,
    points: [
      [30, 40, 0.5],
      [60, 80, 0.75],
    ],
    size: 22,
  });
});

it("round trips rotated outlines, nested frames and a curved connector", () => {
  const kinds = [...GEO_KINDS, "rect", "diamond", "ellipse"] as const;
  const board: Board = {
    ...empty,
    frames: [frame, { ...frame, id: "child", parentId: "f", x: 130, y: 80, clip: false }],
    ink: [
      ...kinds.map((kind) => ({
        ...base,
        kind,
        id: kind,
        parentId: "child",
        rotation: 0.37,
        strokeStyle: "smooth" as const,
      })),
      { ...base, id: "edge", kind: "arrow", routing: "curved", curve: { x: 200, y: 240 } },
    ],
  };
  const { next } = importTldr(empty, exportTldr(board).json, "new");
  expect(next.frames[1]).toMatchObject({ parentId: next.frames[0]!.id, x: 130, y: 80, clip: false });
  for (const [i, kind] of kinds.entries())
    expect(next.ink[i]).toMatchObject({
      kind,
      x1: expect.closeTo(140),
      y1: expect.closeTo(100),
      x2: expect.closeTo(340),
      y2: expect.closeTo(300),
      rotation: 0.37,
      parentId: next.frames[1]!.id,
    });
  expect(next.ink.at(-1)).toMatchObject({ kind: "arrow", curve: { x: 200, y: 240 } });
});

it("reads 2D and pressure-sensitive delta paths from tldraw 5.7", () => {
  const { next } = importTldr(
    empty,
    file(
      { ...record, type: "draw", props: { segments: [{ type: "free", dim: 2, path: "AACgQQAAAEAARABFgE4ARA==" }] } },
      {
        ...record,
        id: "shape:h",
        type: "highlight",
        props: { segments: [{ type: "free", path: "AACgQQAAAEAAAAA/AEQARQC0gE4ARAA5" }] },
      },
    ),
    "new",
  );
  expect(next.ink[0]).toMatchObject({
    kind: "stroke",
    points: [
      [50, 42, 0.5],
      [54, 47, 0.5],
      [80, 51, 0.5],
    ],
  });
  expect(next.ink[1]).toMatchObject({
    kind: "stroke",
    highlighter: true,
    points: [
      [50, 42, 0.5],
      [54, 47, 0.25],
      [80, 51, 0.875],
    ],
  });
});

it("appends all pages clear of existing work, skips media with warnings and never reuses IDs", () => {
  const source = file(
    record,
    { ...page, id: "page:q", index: "a2" },
    { ...record, id: "shape:other", parentId: "page:q" },
    { ...record, id: "shape:img", type: "image" },
  );
  const board = { ...empty, frames: [frame] };
  const { next, warnings } = importTldr(board, source, "p");
  expect(next.ink[0]).toMatchObject({ x1: 796, y1: 50 });
  expect(next.ink[1]).toMatchObject({ x1: 972, y1: 50 });
  expect(next.frames[0]).toBe(frame);
  expect(warnings).toContain("Skipped image");
  expect(() => importTldr(next, source, "p")).toThrow(/ID conflict/);
  expect(new Set(importTldr(next, source, "q").next.ink.map((i) => i.id)).size).toBe(4);
});

it("includes agent primitives but leaves marks out of exported ink", () => {
  const { json, warnings } = exportTldr({
    ...empty,
    primitives: [{ kind: "cloud", id: "cloud", color: "#2f3cff", x: 0, y: 0, w: 90, h: 90, text: "Review" }],
    ink: [{ ...base, kind: "rect", markId: "m" }],
    marks: [{ id: "m", label: "m1", cardId: null, status: "open" }],
  });
  expect(warnings.join(" ")).toContain("marks");
  expect(importTldr(empty, json, "p").next.ink).toMatchObject([{ kind: "cloud", color: "#2f3cff", label: "Review" }]);
});

it("aims automatic bindings at the other endpoint and drops bindings to skipped images", () => {
  const { next, warnings } = importTldr(
    empty,
    file(
      record,
      { ...record, id: "shape:img", type: "image" },
      { ...record, id: "shape:a", type: "arrow", props: { start: { x: -90, y: 35 }, end: { x: 40, y: 35 } } },
      ...[
        ["shape:img", "start"],
        ["shape:r", "end"],
      ].map(([toId, terminal]) => ({
        typeName: "binding",
        type: "arrow",
        fromId: "shape:a",
        toId,
        props: { terminal, normalizedAnchor: { x: 0.5, y: 0.5 } },
      })),
    ),
    "p",
  );
  expect(next.ink[1]).toMatchObject({
    startBinding: undefined,
    endBinding: { targetId: next.ink[0]!.id, anchor: "w" },
  });
  expect(warnings).toContain("Some connectors were imported unbound");
});

it("preserves wide notes, line markers and arrow waypoints in metadata and warns about native differences", () => {
  const { json, warnings } = exportTldr({
    ...empty,
    ink: [
      { ...base, kind: "note", y2: 200 },
      { ...base, kind: "line", id: "line", arrowheadStart: "dot", label: "Example" },
      { ...base, kind: "arrow", id: "arrow", waypoints: [{ x: 205, y: 213 }], spline: "cubic" },
    ],
  });
  expect(warnings).toHaveLength(4);
  expect(importTldr(empty, json, "p").next.ink).toMatchObject([
    { kind: "note", y2: 200 },
    { kind: "line", arrowheadStart: "dot", label: "Example" },
    { kind: "arrow", waypoints: [{ x: 205, y: 213 }], spline: "cubic" },
  ]);
});

it("rejects invalid files and over-limit imports before changing a board", () => {
  expect(() => importTldr(empty, "{", "x")).toThrow(/Invalid JSON/);
  expect(() => importTldr(empty, "{}", "x")).toThrow(/Unsupported/);
  expect(() => importTldr(empty, file(record, record), "x")).toThrow(/duplicate/);
  expect(() => importTldr(empty, file({ ...record, parentId: record.id }), "x")).toThrow(/parents/);
  expect(() => importTldr(empty, file({ ...record, type: "video" }), "x")).toThrow(/Skipped video/);
  expect(() => importTldr(empty, file({ ...record, y: null }), "x")).toThrow(/coordinates/);
  expect(() =>
    importTldr(empty, file({ ...record, type: "frame", props: { ...record.props, name: "x".repeat(201) } }), "x"),
  ).toThrow(/frame title/);
  const board = {
    ...empty,
    ink: Array.from({ length: MAX_CANVAS_SHAPES }, (_, i) => ({ ...base, id: "old" + i, kind: "rect" as const })),
  };
  expect(() => importTldr(board, file(record), "x")).toThrow(/limits/);
  expect(board.ink).toHaveLength(MAX_CANVAS_SHAPES);
  expect(() => exportTldr(empty)).toThrow(/No canvas/);
});

it("keeps custom text colors and grow-to-fit labels while honoring palette changes made in tldraw", () => {
  const { json } = exportTldr({
    ...empty,
    ink: [
      { ...base, kind: "rect", label: "Draft", labelColor: "#293d75", autoSize: true },
      { id: "t", kind: "text", text: "Next", seed: 2, x: 50, y: 60, size: 20, color: "#999999", labelColor: "#234567" },
    ],
  });
  expect(importTldr(empty, json, "first").next.ink).toMatchObject([
    { labelColor: "#293d75", autoSize: true },
    { color: "#234567" },
  ]);
  const file = JSON.parse(json);
  file.records.find((r: { type: string }) => r.type === "geo").props.labelColor = "orange";
  expect(importTldr(empty, JSON.stringify(file), "second").next.ink[0]).toMatchObject({ labelColor: "#e16919" });
});

it("keeps nested list markers, numbered starts, tasks, inline marks and scaled geometry weights", () => {
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text, marks: [{ type: "bold" }] }] });
  const richText = { type: "doc", content: [
    paragraph("Title"),
    { type: "bulletList", content: [
      { type: "listItem", content: [paragraph("First"), { type: "orderedList", attrs: { start: 3 }, content: [
        { type: "listItem", content: [paragraph("Third")] },
        { type: "listItem", content: [paragraph("Fourth")] },
      ] }] },
      { type: "listItem", content: [paragraph("Next")] },
    ] },
    { type: "taskList", content: [
      { type: "taskItem", attrs: { checked: true }, content: [paragraph("Done")] },
      { type: "taskItem", content: [paragraph("Later")] },
    ] },
  ] };
  const source = file(
    { ...record, props: { ...record.props, richText, scale: 2.5 } },
    { ...record, id: "line", type: "line", props: { scale: 0.5, points: { a: { x: 1, y: 1 }, b: { x: 2, y: 2 } } } },
    { ...record, id: "arrow", type: "arrow", props: { scale: 2, start: { x: 1, y: 1 }, end: { x: 20, y: 30 } } },
    { ...record, id: "custom", meta: { draughStrokeWidth: 5 }, props: { ...record.props, scale: 3 } },
  );
  expect(importTldr(empty, source, "p").next.ink).toMatchObject([
    { label: "Title\n• First\n  3. Third\n  4. Fourth\n• Next\n☑ Done\n☐ Later",
      richText: expect.arrayContaining([{ text: "First", bold: true }]), strokeWidth: 10 },
    { kind: "line", strokeWidth: 2 }, { kind: "arrow", strokeWidth: 8 }, { strokeWidth: 5 },
  ]);
});

it("remaps legacy arrow terminals stored inline", () => {
  const source = file(record, { ...record, type: "arrow", id: "arrow", props: {
    start: { type: "binding", boundShapeId: record.id, normalizedAnchor: { x: 1, y: 0.5 } },
    end: { type: "point", x: 160, y: 40 },
  } });
  const { next } = importTldr(empty, source, "copy");
  expect(next.ink[1]).toMatchObject({ startBinding: { targetId: next.ink[0]!.id, anchor: "e" } });
});
