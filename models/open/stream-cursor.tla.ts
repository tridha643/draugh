/**
 * Models one live feed from `makeEventBus` in `src/adapters/events/bus.ts`. Saved events arrive through Kyber
 * (`src/adapters/kyber/events.ts`) and ephemeral ones through an in-process PubSub, so the two can swap order.
 * `viewport.focus` and `trace.updated` carry the board's current seq. `followBoard` in `src/adapters/mcp/channel.ts`
 * moves its cursor to the highest seq it has seen and reconnects with `?since=<cursor>`. One frame is one step because
 * the client handles frames in order.
 *
 * Left out: the 1,000-event window (see `event-replay.tla.ts`) and `workspace.updated`, whose seq is always 0.
 */
const LAST_SEQ = 3;

let boardSeq = 0;
let ephemeralSeq: number | null = null;
let connected = true;
/** Highest saved seq the server has sent on this connection. */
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
  if (ephemeralSeq > cursor) cursor = ephemeralSeq;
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

/** The next connection replays only what follows the cursor, so everything up to it must have been heard. */
export const reconnectSkipsNothing = () => connected || heard.length >= cursor;
