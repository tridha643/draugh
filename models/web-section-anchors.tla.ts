// why: the iframe answers later or never, but its answers keep their order. Not checked: scrolling, reflow, other cards and the canvas save.
import { commitHistory, createHistory, type History, undoHistory } from "../web/src/engine/boardHistory.reference.ts";

type Spot = 0 | 1 | 2;

let history: History<{ spot: Spot; anchor: Spot }> = createHistory({ spot: 0, anchor: 0 });
let asked: Spot[] = [];
let moves: 0 | 1 | 2 = 0;
let undone = false;

export const humanMoves = () => {
  if (moves === 2 || undone) return;
  moves = moves === 0 ? 1 : 2;
  history = commitHistory(history, { spot: moves, anchor: moves });
  asked = [...asked, moves];
};

export const humanUndoes = () => {
  if (moves === 0 || undone) return;
  undone = true;
  history = undoHistory(history);
};

export const iframeAnswers = () => {
  const spot = asked[0];
  if (spot === undefined) return;
  asked = asked.slice(1);
  if (history.present.anchor !== spot) return;
  history = { ...history, present: { ...history.present, anchor: spot } };
};

export const answerTimesOut = () => {
  asked = asked.slice(1);
};

export const shapeIsDrawnWhereItWasLeft = () => history.present.anchor === history.present.spot;
