/**
 * Models one shape drawn over a card's content (`resolveAndPatchAnchor` in `web/src/hooks/useSectionAnchors.ts`,
 * `patchShapeAnchor` in `web/src/useBoardState.ts`). After each move the page asks the card's iframe which element
 * sits under the shape. The answer arrives later, or never, and stores an anchor built from the shape as it was when
 * asked, unless the shape has another anchor by then. The anchor decides where the shape is drawn. Answers from one
 * iframe keep their order. `commitHistory` and `undoHistory` are the real functions, and a spot is a position number.
 *
 * Left out: scrolling, reflow, other cards, and the canvas save, which sends whatever the Board holds.
 */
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
