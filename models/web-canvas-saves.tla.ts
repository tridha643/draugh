/**
 * Models one human shape that is drawn, changed and changed back, and one agent shape, on one Board (`flushCanvas`,
 * `scheduleCanvas` and `refreshRemote` in `web/src/useBoardState.ts`, `setHumanCanvas` in `src/control/canvas.ts`).
 * The browser sends what changed since the canvas it last synced, and the server changes only that. A save is dirty,
 * then sent, then landed, then answered, or it lands and is reported as failed. Saves go one at a time. When the tab
 * hides during a save, the changes also go out at once, and again when both have been answered. A shape whose last
 * save failed or went out early is sent again even if it looks unchanged.
 *
 * A board read is two steps, like in `web-board-reads.tla.ts`. If a save ran beside it, it keeps the local canvas and
 * the Board is read again once saves are done.
 *
 * Left out: undo history, deletes, stacking order, frames, and more than one browser.
 */
type Version = 0 | 1 | 2;
type Canvas = { mine: Version; agent: boolean };
type Save = { mine: Version | null; landed: boolean };

const same = (a: Canvas, b: Canvas) => a.mine === b.mine && a.agent === b.agent;
const apply = (mine: Version | null, to: Canvas): Canvas => (mine === null ? to : { ...to, mine });

let server: Canvas = { mine: 0, agent: false };
let local: Canvas = { mine: 0, agent: false };
let synced: Canvas = { mine: 0, agent: false };
/** The local canvas when the save in flight went out. */
let sent: Canvas = { mine: 0, agent: false };
let steps: 0 | 1 | 2 | 3 = 0;
let dirty = false;
let failed = false;
let resend = false;
let save: Save | null = null;
let early: Save | null = null;
/** The save that repeats `early`, once both are answered. */
let queued = false;
let failures: 0 | 1 = 0;
let agentDrew = false;
let hidden = false;
let unread = false;
let missed = false;
let read: { canvas: Canvas; beside: boolean } | null = null;

const busy = () => dirty || failed || save !== null || early !== null || queued;
const settled = () => !busy() && !unread && !missed && read === null;
const changes = (): Version | null => (resend || local.mine !== synced.mine ? local.mine : null);
const savesMove = () => {
  if (read !== null) read = { ...read, beside: true };
};

export const humanDraws = () => {
  if (steps === 3) return;
  steps = steps === 0 ? 1 : steps === 1 ? 2 : 3;
  local = { ...local, mine: steps === 2 ? 2 : 1 };
  dirty = true;
};

export const agentDraws = () => {
  if (agentDrew) return;
  agentDrew = true;
  server = { ...server, agent: true };
  unread = true;
};

export const saveGoesOut = () => {
  if (save !== null || early !== null || (!dirty && !queued)) return;
  if (!queued) dirty = false;
  queued = false;
  save = { mine: changes(), landed: false };
  sent = local;
  savesMove();
};

export const tabHides = () => {
  if (hidden || !dirty || save === null) return;
  hidden = true;
  dirty = false;
  early = { mine: changes(), landed: false };
  queued = true;
  savesMove();
};

export const saveLands = () => {
  if (save === null || save.landed) return;
  server = apply(save.mine, server);
  save = { ...save, landed: true };
  unread = true;
};

export const earlySaveLands = () => {
  if (early === null || early.landed) return;
  server = apply(early.mine, server);
  early = { ...early, landed: true };
  unread = true;
};

export const saveIsAnswered = () => {
  if (save === null || !save.landed) return;
  synced = sent;
  resend = false;
  failed = false;
  save = null;
  savesMove();
};

/** The save landed, but the browser is told otherwise. The human's next change or Send tries again. */
export const saveFails = () => {
  if (save === null || !save.landed || failures === 1) return;
  failures = 1;
  resend = resend || save.mine !== null;
  failed = true;
  save = null;
  savesMove();
};

export const failedSaveIsRetried = () => {
  if (failed && save === null) dirty = true;
};

export const earlySaveIsAnswered = () => {
  if (early === null || !early.landed || save !== null) return;
  early = null;
  resend = true;
};

export const readStarts = () => {
  if (read !== null || (!unread && (!missed || busy()))) return;
  unread = false;
  if (!busy()) missed = false;
  read = { canvas: server, beside: false };
};

export const readLands = () => {
  if (read === null) return;
  if (busy() || read.beside) missed = true;
  else if (!missed && !same(read.canvas, synced)) {
    synced = read.canvas;
    local = read.canvas;
  }
  read = null;
};

const drawn = () => (steps === 0 ? 0 : steps === 2 ? 2 : 1);

export const agentShapeIsKept = () => !agentDrew || server.agent;

export const humanShapeIsSaved = () => !settled() || server.mine === drawn();

export const humanShapeStaysAsDrawn = () => local.mine === drawn();

export const browserShowsTheServersCanvas = () => !settled() || same(local, server);
