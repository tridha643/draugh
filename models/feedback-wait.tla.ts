// why: `takeUserFeedback` moves the in-memory cursor and returns the marks without yielding, so taking marks is one step. Not checked: several marks or waits, a second process, lost replies and a cancellation in transit.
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

/** @strongFair */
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
