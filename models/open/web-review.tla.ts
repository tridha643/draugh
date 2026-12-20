/**
 * Models a human sending a review while an agent writes a card (`submitFeedback` and `onEvent` in
 * `web/src/useBoardState.ts`, `applyEvent` in `web/src/engine/boardMerge.ts`). The reply and the event stream use
 * separate connections, so the reply can land before older events. The reply raises the browser's `seq`, and
 * `applyEvent` skips any event at or below it. A board read is one step here, because only the skipped event matters.
 *
 * Left out: note saves before the review, retries, and slow board reads (see `web-board-reads.tla.ts`).
 */
let serverSeq = 1;
let agentWrote = false;
let events: number[] = [];
let localSeq = 1;
let showsAgentWrite = false;
let review: "unsent" | "sent" | "answered" = "unsent";
let reviewSeq = 0;

export const agentWrites = () => {
  if (agentWrote) return;
  agentWrote = true;
  serverSeq += 1;
  events = [...events, serverSeq];
};

export const humanSends = () => {
  if (review !== "unsent") return;
  review = "sent";
  serverSeq += 1;
  reviewSeq = serverSeq;
  events = [...events, serverSeq];
};

export const replyLands = () => {
  if (review !== "sent") return;
  review = "answered";
  localSeq = Math.max(localSeq, reviewSeq);
};

export const eventArrives = () => {
  const seq = events[0];
  if (seq === undefined) return;
  events = events.slice(1);
  if (seq <= localSeq) return;
  localSeq = serverSeq;
  showsAgentWrite = agentWrote;
};

export const agentWriteShowsUp = () => events.length > 0 || !agentWrote || showsAgentWrite;
