// why: the reply and the event stream use separate connections, so the reply can land before older events. Not checked: note saves before the review, retries and slow Board reads.
let serverSeq = 1;
let agentWrote = false;
let events: number[] = [];
let localSeq = 1;
let showsAgentWrite = false;
let review: "unsent" | "sent" | "answered" = "unsent";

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
  events = [...events, serverSeq];
};

export const replyLands = () => {
  if (review !== "sent") return;
  review = "answered";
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
