// why: `updateCanvas` picks the id, builds the list and saves it under the Board's row lock, so an edit is one step. Not checked: frames, patches, locks, callouts with their own ids and the browser's saves.
import { freshAnnotationId } from "../src/domain/annotation-parts.ts";
import { freshId } from "../src/domain/canvas.ts";

type Agent = "claude" | "codex";
interface Shape {
  id: string;
  callout: string;
}

let shapes: Shape[] = [{ id: "sh-1", callout: "" }];
let hasCallout: Record<Agent, boolean> = { claude: false, codex: false };
let saved = 1;
let erased = 0;
let primitives: string[] = [];
let drawn = 0;
let cleared = 0;

export const addCallout = (agent: Agent) => {
  if (hasCallout[agent]) return;
  const callout = freshAnnotationId({
    cards: [],
    agentPrimitives: [],
    canvasFrames: [],
    canvasShapes: shapes.map(({ id }) => ({ id, kind: "text", seed: 1, x: 0, y: 0, text: "" })),
  });
  const rest = shapes.filter((shape) => shape.callout !== callout);
  shapes = [...rest, { id: `${callout}-label`, callout }, { id: `${callout}-arrow`, callout }];
  hasCallout = { ...hasCallout, [agent]: true };
  saved += 2;
};

export const eraseShape = (index: 0 | 1 | 2 | 3 | 4) => {
  const gone = shapes[index];
  if (gone === undefined || erased === 2) return;
  shapes = shapes.filter((shape) => shape.id !== gone.id);
  erased += 1;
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

export const everySavedShapeSurvives = () => shapes.length === saved - erased;

export const drawingNeverReplacesAnotherPrimitive = () => primitives.length === drawn - cleared;
