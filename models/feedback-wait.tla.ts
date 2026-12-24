// why: taking marks is one step here, but `takeUserFeedback` moves the cursor in the database before it returns them. Not checked: a cancellation after the cursor moves but before the marks return, which loses them, several marks or waits, a second process and lost replies.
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
