/**
 * Models two T3 threads connecting to one Board id while a human deletes and recreates that Board: `connect` and the
 * `create_board` branch of `adapt` in `scripts/t3-bridge.mjs`, and `connect`, `disconnect` and `expire` in
 * `scripts/t3-routes.mjs`. Draugh answers with the Board's generation, then the bridge saves the route in SQLite, so
 * connecting is two steps. `expire` deletes by binding and a generation never comes back, so the relay is one step.
 *
 * Left out: cursors, the thread's private default Board, and delivery (`t3-review-delivery.tla.ts`).
 */
type Thread = "a" | "b";
type Generation = 0 | 1 | 2 | 3;
interface Route {
  thread: Thread;
  generation: Generation;
}

let live: Generation = 1;
let newest: Generation = 1;
let route: Route | null = null;
/** The generation each thread holds between Draugh's answer and its SQLite write. */
let answered: Record<Thread, Generation> = { a: 0, b: 0 };
/** The generation each thread was last told it is connected to. */
let told: Record<Thread, Generation> = { a: 0, b: 0 };

export const askToConnect = (thread: Thread) => {
  if (live === 0 || answered[thread] !== 0) return;
  answered[thread] = live;
};

export const createBoard = (thread: Thread) => {
  if (live !== 0 || answered[thread] !== 0 || newest === 3) return;
  newest = newest === 1 ? 2 : 3;
  live = newest;
  answered[thread] = live;
};

/** `INSERT OR REPLACE ... WHERE NOT EXISTS (same board, same generation)`, then the owner check. */
export const saveRoute = (thread: Thread) => {
  const generation = answered[thread];
  if (generation === 0) return;
  if (route === null || route.generation !== generation) route = { thread, generation };
  if (route.thread === thread) told[thread] = generation;
  answered[thread] = 0;
};

export const disconnect = (thread: Thread) => {
  if (route === null || route.thread !== thread) return;
  route = null;
  told[thread] = 0;
};

export const humanDeletesBoard = () => {
  live = 0;
};

export const relayExpiresOldRoute = () => {
  if (route === null || route.generation === live) return;
  route = null;
};

const connected = (thread: Thread) => live !== 0 && told[thread] === live;

export const connectedThreadKeepsItsRoute = () =>
  (!connected("a") || (route !== null && route.thread === "a" && route.generation === live)) &&
  (!connected("b") || (route !== null && route.thread === "b" && route.generation === live));

export const oneThreadOwnsTheBoard = () => !(connected("a") && connected("b"));
