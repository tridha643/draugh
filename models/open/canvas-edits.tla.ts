/**
 * Models two agents highlighting something at once (`src/control/annotate.ts`, `src/control/canvas.ts`) and agents
 * drawing and clearing primitives. An unnamed highlight reads the board to pick its id, `mutateCanvas` reads it again
 * to build the next shape list, and `setHumanCanvas` (`src/adapters/kyber/store.ts`) replaces the whole list in a later
 * transaction, so an edit is three steps. Draws run one at a time here, which makes each a single step.
 * `freshId` is the real function.
 *
 * Left out: frames, patches, locks, two draws at once (the same read-then-replace), and the browser's whole-canvas
 * save, which replaces the canvas on purpose.
 */
import { freshId } from "../../src/domain/canvas.ts";

type Agent = "claude" | "codex";
interface Shape {
  id: string;
  author: Agent;
}
interface Edit {
  step: "idle" | "named" | "planned" | "saved";
  id: string;
  next: Shape[];
}

const IDLE: Edit = { step: "idle", id: "", next: [] };

let shapes: Shape[] = [];
let edits: { claude: Edit; codex: Edit } = { claude: IDLE, codex: IDLE };
let primitives: string[] = [];
let drawn = 0;
let cleared = 0;

export const pickId = (agent: Agent) => {
  if (edits[agent].step !== "idle") return;
  const id = freshId("an-", new Set(shapes.map((shape) => shape.id)));
  edits = { ...edits, [agent]: { step: "named", id, next: [] } };
};

export const planShapes = (agent: Agent) => {
  const edit = edits[agent];
  if (edit.step !== "named") return;
  const next = [...shapes.filter((shape) => shape.id !== edit.id), { id: edit.id, author: agent }];
  edits = { ...edits, [agent]: { step: "planned", id: edit.id, next } };
};

export const saveShapes = (agent: Agent) => {
  const edit = edits[agent];
  if (edit.step !== "planned") return;
  shapes = edit.next;
  edits = { ...edits, [agent]: { step: "saved", id: edit.id, next: [] } };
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

const survives = (agent: Agent) => edits[agent].step !== "saved" || shapes.some((shape) => shape.author === agent);

export const everySavedShapeSurvives = () => survives("claude") && survives("codex");

export const highlightsNeverShareAnId = () =>
  edits.claude.step !== "saved" || edits.codex.step !== "saved" || edits.claude.id !== edits.codex.id;

export const drawingNeverReplacesAnotherPrimitive = () => primitives.length === drawn - cleared;
