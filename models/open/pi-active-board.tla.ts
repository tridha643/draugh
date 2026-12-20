/**
 * Models the Pi extension's active Board across one batch of parallel tool calls and a resumed session: `execute`,
 * `activate` and `lastActiveBoard` in `extensions/draugh.js`. Pi runs the calls in one assistant message at the same
 * time, then saves their results in the order the assistant wrote them (Pi's `docs/extensions.md`, parallel tool mode).
 * A call picks its Board and starts in one step, then saves the active Board in its result when it finishes.
 *
 * Left out: the `/draugh board` command, `/tree`, failed calls, and more than two calls.
 */
type Board = "main" | "topic";
type Call = "idle" | "running" | Board;

let createCall: Call = "idle";
let readCall: Call = "idle";
let createIsFirst: boolean;
let active: Board = "main";
let resumed: Board | null = null;

export const startBatch = () => {
  if (createCall !== "idle") return;
  createCall = "running";
  readCall = "running";
};

/** `create_board` makes the new Board active before it returns. */
export const finishCreate = () => {
  if (createCall !== "running") return;
  active = "topic";
  createCall = active;
};

export const finishRead = () => {
  if (readCall !== "running") return;
  readCall = active;
};

export const resumeSession = () => {
  if (resumed !== null || createCall === "idle" || createCall === "running") return;
  if (readCall === "idle" || readCall === "running") return;
  resumed = createIsFirst ? readCall : createCall;
};

export const activeBoardSurvivesResume = () => resumed === null || resumed === active;
