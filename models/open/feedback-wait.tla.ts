/**
 * Models one agent's `wait_for_feedback`: `waitForFeedback` in `src/control/marks.ts` reached through
 * `src/adapters/http/server.ts` or the stdio bridge (`forwardMcpLine` in `src/adapters/http/client.ts`).
 * `takeUserFeedback` moves the in-memory cursor without yielding, then waits for the cursor file, so taking marks is two
 * steps. A timeout ends only the wait for a mark, never the take. A cancelled MCP call keeps running on the server because
 * `notifications/cancelled` is ignored.
 *
 * Left out: several marks, a second process (see `feedback-cursor-file.tla.ts`), and replies lost on the network.
 */
type Wait = "idle" | "waiting" | "saving";

let markExists = false;
let cursorPastMark = false;
let wait: Wait = "idle";
let callerListening = false;
let cancelled = false;
let deliveries = 0;

export const drawMark = () => {
  markExists = true;
};

export const startWait = () => {
  if (wait !== "idle") return;
  wait = "waiting";
  callerListening = true;
  cancelled = false;
};

/** Runs when the mark arrives, or finds it after the timeout. */
export const take = () => {
  if (wait !== "waiting" || !markExists || cursorPastMark) return;
  cursorPastMark = true;
  wait = "saving";
};

export const reply = () => {
  if (wait !== "saving") return;
  wait = "idle";
  if (callerListening) deliveries += 1;
  callerListening = false;
};

export const timeOut = () => {
  if (wait !== "waiting" || (markExists && !cursorPastMark)) return;
  wait = "idle";
  callerListening = false;
};

export const cancel = () => {
  if (wait === "idle" || !callerListening) return;
  callerListening = false;
  cancelled = true;
};

export const markArrivesAtMostOnce = () => deliveries <= 1;

const isLost = () => cursorPastMark && wait === "idle" && deliveries === 0;

export const cancelledWaitKeepsTheMark = () => !(isLost() && cancelled);

export const timeoutKeepsTheMark = () => !(isLost() && !cancelled);
