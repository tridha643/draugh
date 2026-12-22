// why: `updateCanvas` picks the id, builds the list and saves it under the Board's row lock, so an edit is one step. Not checked: frames, patches, locks and the browser's saves.
import { freshId } from "../src/domain/canvas.ts";

type Agent = "claude" | "codex";
interface Shape {
  id: string;
  author: Agent;
}

let shapes: Shape[] = [];
let highlights: Record<Agent, string> = { claude: "", codex: "" };
let primitives: string[] = [];
let drawn = 0;
let cleared = 0;

export const highlight = (agent: Agent) => {
  if (highlights[agent] !== "") return;
  const id = freshId("an-", new Set(shapes.map((shape) => shape.id)));
  shapes = [...shapes.filter((shape) => shape.id !== id), { id, author: agent }];
  highlights = { ...highlights, [agent]: id };
};

export const drawPrimitive = () => {
  if (drawn === 3) return;
  const id = freshId("p", new Set(primitives));
  primitives = [...primitives.filter((other) => other !== id), id];
  drawn += 1;
};

export const clearPrimitive = (id: "p1" | "p2" | "p3" | "p4") => {
  if (!primitives.includes(id)) return;
  primitives = primitives.filter((other) => other !== id);
  cleared += 1;
};

const survives = (agent: Agent) =>
  highlights[agent] === "" || shapes.some((shape) => shape.id === highlights[agent] && shape.author === agent);

export const everySavedShapeSurvives = () => survives("claude") && survives("codex");

export const drawingNeverReplacesAnotherPrimitive = () => primitives.length === drawn - cleared;
