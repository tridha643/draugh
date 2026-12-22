// why: Draugh answers, the bridge drops a dead route, then it saves its own, so connecting is three steps. A generation never comes back, so expiring is one. Not checked: cursors, the private default Board and delivery.
type Thread = "a" | "b";
type Generation = 0 | 1 | 2 | 3;
interface Route {
  thread: Thread;
  generation: Generation;
}

let live: Generation = 1;
let newest: Generation = 1;
let route: Route | null = null;
let answered: Record<Thread, Generation> = { a: 0, b: 0 };
let staleRouteDropped: Record<Thread, boolean> = { a: false, b: false };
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

export const dropStaleRoute = (thread: Thread) => {
  if (answered[thread] === 0 || staleRouteDropped[thread]) return;
  staleRouteDropped[thread] = true;
  if (route !== null && route.generation !== answered[thread] && route.generation !== live) route = null;
};

export const saveRoute = (thread: Thread) => {
  if (!staleRouteDropped[thread]) return;
  if (route === null) route = { thread, generation: answered[thread] };
  if (route.thread === thread) told[thread] = answered[thread];
  staleRouteDropped[thread] = false;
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
