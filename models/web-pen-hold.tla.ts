/**
 * One pen stroke in useCanvasGestures. A timer can fire before the recognizer finishes loading.
 * Start at eight samples, allow a little jitter and a move, then release or cancel and undo.
 * Use the real rest detection, recognizer and history. Omit DOM rendering and persistence.
 */
import { penRest, type PenRest } from "../web/src/engine/gesture.ts";
import { commitHistory, createHistory, type History, undoHistory } from "../web/src/engine/boardHistory.reference.ts";
import { recognizeShape } from "../web/src/engine/shapeRecognizer.ts";

const points = Array.from({ length: 10 }, (_, i) => [i * 10, 0] as const);
let samples = 8;
let rest: PenRest | null = penRest(null, { x: 70, y: 0 }, samples);
let loading: PenRest | null = null;
let preview: number | null = null;
let phase: "drawing" | "cancelled" | "released" | "undone" = "drawing";
let history: History<number | null> = createHistory<number | null>(null);
let released: number | null = null;

export const move = (jitter: boolean) => {
  if (!rest || samples === 10) return;
  samples++;
  const next = penRest(rest, { x: jitter ? rest.x + 3 : rest.x + 4, y: 0 }, samples);
  if (next !== rest) preview = null;
  rest = next;
};

export const timerFires = () => {
  if (rest && !loading && !preview) loading = rest;
};

export const recognizerLoads = () => {
  const pending = loading;
  loading = null;
  if (!pending || pending !== rest) return;
  const shape = recognizeShape(points.slice(0, pending.samples));
  if (shape) preview = shape.x2;
};

export const endGesture = (cancel: boolean) => {
  if (phase !== "drawing") return;
  if (cancel) phase = "cancelled";
  else {
    phase = "released";
    released = preview ?? 0; // zero represents a raw stroke
    history = commitHistory(history, released);
  }
  rest = null;
  preview = null;
};

export const undoStroke = () => {
  if (phase !== "released") return;
  history = undoHistory(history);
  phase = "undone";
};

export const onlyCurrentRestCanPreview = () => preview === null || (rest !== null && preview === (rest.samples - 1) * 10);
export const onlyReleaseEditsHistory = () =>
  phase === "released"
    ? history.present === released && history.past.length === 1
    : history.present === null && history.past.length === 0;
