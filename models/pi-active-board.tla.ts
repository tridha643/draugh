// why: `create_board` is a sequential tool, so Pi runs its batch one call at a time and saves the results in that order. Not checked: `/draugh board`, `/tree`, failed calls and more than two calls.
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

export const finishCreate = () => {
  if (createCall !== "running" || (!createIsFirst && readCall === "running")) return;
  active = "topic";
  createCall = active;
};

export const finishRead = () => {
  if (readCall !== "running" || (createIsFirst && createCall === "running")) return;
  readCall = active;
};

export const resumeSession = () => {
  if (resumed !== null || createCall === "idle" || createCall === "running") return;
  if (readCall === "idle" || readCall === "running") return;
  resumed = createIsFirst ? readCall : createCall;
};

export const activeBoardSurvivesResume = () => resumed === null || resumed === active;
