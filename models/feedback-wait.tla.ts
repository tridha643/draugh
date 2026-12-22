/**
 * Models one agent's `wait_for_feedback`: `waitForFeedback` in `src/control/marks.ts` reached through
 * `src/adapters/http/routes/marks.ts`, or over stdio through `serveLines` in `src/adapters/mcp/server.ts`. A timeout or a
 * cancellation only ends the wait for a mark. `takeUserFeedback` moves the in-memory cursor and returns the marks without
 * yielding, and the cursor is saved in the background, so taking marks is one step.
 *
 * Left out: several marks, several waits at once, a second process (see `feedback-cursor-file.tla.ts`), replies lost on the
 * network, and a mark taken while the cancellation is still on its way to the server.
 */
type Wait = "idle" | "waiting" | "timedOut";

let markExists = false;
let cursorPastMark = false;
let wait: Wait = "idle";
let deliveries = 0;

export const drawMark = () => {
  markExists = true;
};

/** @fair */
export const startWait = () => {
  if (wait !== "idle") return;
  wait = "waiting";
};

export const timeOut = () => {
  if (wait !== "waiting") return;
  wait = "timedOut";
};

export const cancel = () => {
  if (wait === "idle") return;
  wait = "idle";
};

/**
 * A waiting call takes the mark once it arrives. A timed-out call looks one last time.
 * @strongFair
 */
export const takeMarks = () => {
  if (wait === "idle" || (wait === "waiting" && (!markExists || cursorPastMark))) return;
  if (markExists && !cursorPastMark) {
    cursorPastMark = true;
    deliveries += 1;
  }
  wait = "idle";
};

export const markArrivesAtMostOnce = () => deliveries <= 1;

export const cursorNeverPassesAnUndeliveredMark = () => !cursorPastMark || deliveries === 1;

const isDelivered = () => deliveries === 1;

/** @leadsTo isDelivered */
export const markIsWaiting = () => markExists && deliveries === 0;
