import { expect, it } from "vitest";
import { forkNoteLines } from "./forkNote";

const controls = [
  { key: "fare", type: "toggle", label: "Fare on button", default: false },
  { key: "radius", type: "range", label: "Radius", min: 0, max: 24, default: 4 },
  { key: "color", type: "color", label: "Button color", default: "#245d49" },
  { key: "size", type: "select", label: "Density of the seat list", options: ["compact", "roomy for large hands"], default: "compact" },
];
const saved = { fare: false, radius: 8, color: "#245d49", size: "compact" };
const linesFor = (changes: Record<string, string | number | boolean>) => forkNoteLines(JSON.stringify({ controls, values: saved }), { ...saved, ...changes });

it("names each changed control, with the saved value where it helps", () => {
  expect(linesFor({ fare: true, radius: 12 })).toEqual(["Fare on button: on", "Radius: 8 → 12"]);
  expect(linesFor({ color: "#b84a2e" })).toEqual(["Button color: #b84a2e"]);
});

it("keeps many or long changes short enough for a phone", () => {
  expect(linesFor({ fare: true, radius: 12, color: "#b84a2e", size: "roomy for large hands" })).toEqual(["Fare on button: on", "Radius: 8 → 12", "+2 more"]);
  expect(linesFor({ size: "roomy for large hands" })).toEqual(["Density of the se…: roomy for large…"]);
});

it("writes nothing when no control changed or the controls can't be read", () => {
  expect(linesFor({})).toEqual([]);
  expect(forkNoteLines("{}", { fare: true })).toEqual([]);
});
