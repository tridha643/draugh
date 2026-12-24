import { expect, test } from "vitest";
import { stateDiagram } from "./review-diagrams.mjs";
import { clearestGrouping, groupStates, stateGraph } from "./tla-graph.mjs";

const checkerTest = (name, run) => test(name, run, 30_000);

const JOB = `type Phase = "idle" | "running" | "done";
let job = { phase: "idle" as Phase, tries: 0 };
let seen = false;
export const start = () => {
  if (job.phase !== "idle") return;
  job = { phase: "running", tries: job.tries + 1 };
};
export const finish = () => {
  if (job.phase !== "running") return;
  job = { ...job, phase: "done" };
};
export const look = () => {
  seen = true;
};
export const triesOnce = () => job.tries <= 1;
`;
const graphOf = (source) => stateGraph("job.tla.ts", source);

checkerTest("records every state and names the fields inside it", async () => {
  const graph = await graphOf(JOB);
  expect(graph.states).toHaveLength(6);
  expect(Object.fromEntries(graph.states[graph.starts[0]])).toEqual({
    "job.phase": '"idle"',
    "job.tries": "0",
    seen: "false",
  });
});

checkerTest("merges states that share the chosen values and keeps the steps between them", async () => {
  const { groups, moves } = groupStates(await graphOf(JOB), ["job.phase"]);
  expect(groups).toEqual([
    { values: ['"idle"'], isStart: true, isEnd: false },
    { values: ['"running"'], isStart: false, isEnd: false },
    { values: ['"done"'], isStart: false, isEnd: true },
  ]);
  expect(moves).toEqual([
    { from: 0, to: 1, actions: ["start"] },
    { from: 1, to: 2, actions: ["finish"] },
  ]);
});

checkerTest("picks values that show every action when they fit", async () => {
  const best = clearestGrouping(await graphOf(JOB));
  expect(best.by).toEqual(["job.phase", "seen"]);
  expect([...best.actions].sort()).toEqual(["finish", "look", "start"]);
});

checkerTest("names the actions a diagram leaves out and escapes the values it shows", async () => {
  const graph = await graphOf(JOB.replaceAll('"idle"', '"<b>;#idle"'));
  const drawn = stateDiagram("tla:job:states", groupStates(graph, ["job.phase"]), ["start", "finish", "look"]);
  expect(drawn).toContain("Not shown, because they never change these values: Look.");
  expect(drawn).toContain("&lt;b&gt;;#idle");
  expect(drawn).not.toContain("<b>;");
});

checkerTest("returns nothing for a model too large to record in time", async () => {
  expect(await stateGraph("job.tla.ts", JOB, -1)).toBeNull();
});
