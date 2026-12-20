/**
 * Models two human shapes and one agent shape on one Board (`flushCanvas`, `scheduleCanvas` and `refreshRemote` in
 * `web/src/useBoardState.ts`, `setHumanCanvas` in `src/control/canvas.ts`). The browser saves its whole canvas with
 * one PUT, which replaces the server's. A save is dirty, then sent, then landed, then answered. Normal saves queue
 * behind the previous one, and a save from a hidden tab goes at once. A board read is two steps, like in
 * `web-board-reads.tla.ts`, and keeps the local canvas while a save is dirty or in flight, or when the server holds
 * what this browser last synced.
 *
 * Left out: undo, deletes, frames, failed saves (see `web-outbox.tla.ts`), and more than one browser.
 */
type Canvas = { one: boolean; two: boolean; agent: boolean };
type Save = { canvas: Canvas; landed: boolean };

const empty: Canvas = { one: false, two: false, agent: false };
const same = (a: Canvas, b: Canvas) => a.one === b.one && a.two === b.two && a.agent === b.agent;

let server: Canvas = empty;
let local: Canvas = empty;
let synced: Canvas = empty;
let dirty = false;
let saves: Save[] = [];
let drawn: 0 | 1 | 2 = 0;
let agentDrew = false;
let hidden = false;
let unread = false;
let read: Canvas | null = null;

const settled = () => !dirty && saves.length === 0 && !unread && read === null;

export const humanDraws = () => {
  if (drawn === 2) return;
  local = drawn === 0 ? { ...local, one: true } : { ...local, two: true };
  drawn = drawn === 0 ? 1 : 2;
  dirty = true;
};

export const agentDraws = () => {
  if (agentDrew) return;
  agentDrew = true;
  server = { ...server, agent: true };
  unread = true;
};

export const otherEventArrives = () => {
  unread = true;
};

export const saveGoesOut = () => {
  if (!dirty || saves.length > 0) return;
  dirty = false;
  saves = [{ canvas: local, landed: false }];
};

export const tabHides = () => {
  if (hidden) return;
  hidden = true;
  if (!dirty) return;
  dirty = false;
  saves = [...saves, { canvas: local, landed: false }];
};

export const saveLands = (index: 0 | 1) => {
  const save = saves[index];
  if (save === undefined || save.landed) return;
  server = save.canvas;
  unread = true;
  saves = saves.map((entry) => (entry === save ? { ...entry, landed: true } : entry));
};

export const saveIsAnswered = (index: 0 | 1) => {
  const save = saves[index];
  if (save === undefined || !save.landed) return;
  synced = save.canvas;
  saves = saves.filter((entry) => entry !== save);
};

export const readStarts = () => {
  if (!unread || read !== null) return;
  unread = false;
  read = server;
};

export const readLands = () => {
  if (read === null) return;
  const busy = dirty || saves.length > 0;
  if (!busy && !same(read, synced)) {
    synced = read;
    local = read;
  }
  read = null;
};

export const agentShapeIsKept = () => !agentDrew || server.agent;

export const humanShapesAreKept = () => !settled() || ((drawn < 1 || server.one) && (drawn < 2 || server.two));

export const drawnShapesStayVisible = () => (drawn < 1 || local.one) && (drawn < 2 || local.two);

export const browserShowsTheServersCanvas = () => !settled() || same(local, server);
