// why: saved events arrive through Kyber and ephemeral ones through a PubSub, so the two can swap order. Not checked: the 1,000-event pages and `workspace.updated`.
const LAST_SEQ = 3;

let boardSeq = 0;
let ephemeralSeq: number | null = null;
let connected = true;
let sent = 0;
let cursor = 0;
let heard: number[] = [];

export const saveReview = () => {
  if (boardSeq >= LAST_SEQ) return;
  boardSeq += 1;
};

export const publishEphemeral = () => {
  if (!connected || ephemeralSeq !== null) return;
  ephemeralSeq = boardSeq;
};

export const deliverSaved = () => {
  if (!connected || sent >= boardSeq) return;
  sent += 1;
  heard = [...heard, sent];
  if (sent > cursor) cursor = sent;
};

export const deliverEphemeral = () => {
  if (!connected || ephemeralSeq === null) return;
  ephemeralSeq = null;
};

export const dropLink = () => {
  if (!connected) return;
  connected = false;
  ephemeralSeq = null;
};

export const reconnect = () => {
  if (connected) return;
  connected = true;
  sent = cursor;
};

export const reviewsArriveInOrderOnce = () => heard.every((seq, index) => index === 0 || seq > heard[index - 1]);

export const reconnectSkipsNothing = () => connected || heard.length >= cursor;
