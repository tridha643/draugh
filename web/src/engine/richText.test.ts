import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InkShapeView } from "../primitives/InkLayer";
import { editRuns, toggleFormat } from "./richText";
import { restyleShape } from "./riggingGeometry";

it("preserves the unaffected styles when typing, replacing across runs, or deleting", () => {
  const runs = [
    { text: "Red", bold: true },
    { text: " flag", italic: true },
  ];
  expect(editRuns(runs, "Red! flag")).toEqual([{ text: "Red!", bold: true }, runs[1]]);
  expect(editRuns(runs, "Ready ag")).toEqual([
    { text: "Ready ", bold: true },
    { text: "ag", italic: true },
  ]);
  expect(editRuns(runs, " flag")).toEqual([runs[1]]);
  expect(editRuns(runs, "")).toBeUndefined();
  expect(toggleFormat(runs, "underline", 2, 6)).toEqual([
    { text: "Re", bold: true },
    { text: "d", bold: true, underline: true },
    { text: " fl", italic: true, underline: true },
    { text: "ag", italic: true },
  ]);
});

it("draws formatted text across wrapped lines with a separate label color", () => {
  const box = { kind: "note" as const, id: "note", x1: 50, y1: 0, x2: 170, y2: 20, seed: 1, label: "One two three" };
  const shape = restyleShape(box, {
    richText: [
      { text: "One ", bold: true },
      { text: "two three", italic: true, underline: true },
    ],
    labelColor: "#112233",
    align: "end",
    verticalAlign: "start",
    fontFamily: "serif",
    autoSize: true,
  });
  expect(shape.y2).toBe(78);
  const svg = renderToStaticMarkup(createElement(InkShapeView, { shape }));
  expect(svg).toContain('data-font="serif"');
  expect(svg).toContain('text-anchor="end"');
  expect(svg).toContain('fill="#112233"');
  expect(svg).toContain("font-weight:bold");
  expect(svg).toContain("text-decoration:underline");
  expect(svg).toContain('dy="1.35em"');
  expect(svg).toContain(">three</tspan>");
});
