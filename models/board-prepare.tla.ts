// why: creating the Board is an await that can fail, so each caller resumes in its own step. Not checked: a Board deleted after it was prepared.
type Call = "first" | "second" | "third";
type Phase = "idle" | "waiting" | "forwarded" | "failed";
type Attempt = "none" | "running" | "succeeded" | "failed";

let ready: 0 | 1 | 2 | 3 = 0;
let attempts: Attempt[] = [];
let phase: Record<Call, Phase> = { first: "idle", second: "idle", third: "idle" };
let awaiting: Record<Call, 0 | 1 | 2 | 3> = { first: 0, second: 0, third: 0 };
let boardExists = false;

export const call = (id: Call) => {
  if (phase[id] !== "idle") return;
  if (ready === 0) {
    attempts = [...attempts, "running"];
    ready = attempts.length as 1 | 2 | 3;
  }
  awaiting[id] = ready;
  phase[id] = "waiting";
};

export const finishPrepare = (index: 0 | 1 | 2, works: boolean) => {
  if (attempts[index] !== "running") return;
  attempts = attempts.map((attempt, at) => (at === index ? (works ? "succeeded" : "failed") : attempt));
  if (works) boardExists = true;
};

export const resume = (id: Call) => {
  if (phase[id] !== "waiting") return;
  const attempt = attempts[awaiting[id] - 1];
  if (attempt === "succeeded") phase[id] = "forwarded";
  if (attempt === "failed") {
    ready = 0;
    phase[id] = "failed";
  }
};

const ran = (id: Call) => phase[id] === "forwarded";

export const boardExistsBeforeForwarding = () => boardExists || (!ran("first") && !ran("second") && !ran("third"));

const settled = (id: Call) => phase[id] !== "waiting";

export const failureIsNotRemembered = () =>
  ready === 0 || attempts[ready - 1] !== "failed" || !settled("first") || !settled("second") || !settled("third");
