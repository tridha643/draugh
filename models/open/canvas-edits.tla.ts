/**
 * Two agents highlighting something at once (`src/control/annotate.ts`) while agents draw and clear primitives
 * (`src/control/canvas.ts`).
 *
 * The store's `updateCanvas` picks the id, builds the next list and saves it while it holds the board row, so each
 * edit is one step. Reading the board in an earlier step instead loses shapes and gives both highlights one id.
 * `freshId` is the real function.
 *
 * Left out: frames, patches, locks, and the browser's whole-canvas save, which replaces the canvas on purpose.
 */
import { freshId } from "../../src/domain/canvas.ts";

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

/** `addPrimitives` numbers a new primitive past the current count. */
export const drawPrimitive = () => {
  if (drawn === 3) return;
  const id = `p${primitives.length + 1}`;
  primitives = [...primitives.filter((other) => other !== id), id];
  drawn += 1;
};

export const clearPrimitive = (id: "p1" | "p2" | "p3") => {
  if (!primitives.includes(id)) return;
  primitives = primitives.filter((other) => other !== id);
  cleared += 1;
};

const survives = (agent: Agent) =>
  highlights[agent] === "" || shapes.some((shape) => shape.id === highlights[agent] && shape.author === agent);

export const everySavedShapeSurvives = () => survives("claude") && survives("codex");

export const drawingNeverReplacesAnotherPrimitive = () => primitives.length === drawn - cleared;
