import { expect, test } from "vitest";
import { stateDiagram } from "./review-diagrams.mjs";
import { clearestGrouping, groupStates, stateGraph } from "./tla-graph.mjs";
import "./tla-test-setup.mjs";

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

const LISTS = `let log: { by: string; at: number[] }[] = [];
let last = { at: [] as number[], by: { name: "none" } };
export const add = () => {
  if (log.length > 0) return;
  log = [{ by: "me", at: [1, 2] }];
  last = { at: [1, 2], by: { name: "me" } };
};
export const isShort = () => log.length < 2;
`;

checkerTest("names each field and the length of each list", async () => {
  const { states, starts, steps } = await graphOf(LISTS);
  expect(states.map((state) => Object.fromEntries(state))).toEqual([
    { log: "[]", "log.length": "0", "last.at": "[]", "last.at.length": "0", "last.by.name": '"none"' },
    {
      log: '[{ by: "me", at: [1, 2] }]',
      "log.length": "1",
      "last.at": "[1, 2]",
      "last.at.length": "2",
      "last.by.name": '"me"',
    },
  ]);
  expect(starts).toEqual([0]);
  expect(steps).toContainEqual([0, 1, "add"]);
});

checkerTest("returns nothing for a model with a broken rule", async () => {
  expect(await graphOf(LISTS.replace("log.length < 2", "log.length < 1"))).toBeNull();
});

const stateOf = (values) => new Map(Object.entries(values));

test("groups states by the chosen values, with every start, end and action", () => {
  const states = [{ a: "0", b: "0" }, { a: "0", b: "1" }, { a: "1", b: "0" }, { b: "1" }].map(stateOf);
  const steps = [
    [0, 1, "stay"],
    [1, 2, "go"],
    [0, 2, "go"],
    [0, 2, "fly"],
    [2, 2, "spin"],
    [3, 0, "back"],
  ];
  const grouped = groupStates({ states, starts: [0, 3], steps }, ["a"]);
  expect(grouped).toEqual({
    by: ["a"],
    groups: [
      { values: ["0"], isStart: true, isEnd: false },
      { values: ["1"], isStart: false, isEnd: true },
      { values: ["(not set)"], isStart: true, isEnd: false },
    ],
    moves: [
      { from: 0, to: 1, actions: ["fly", "go"] },
      { from: 2, to: 0, actions: ["back"] },
    ],
    actions: new Set(["fly", "go", "back"]),
  });
  expect(groupStates({ states, starts: [0], steps: [[1, 2, "go"]] }, ["b"]).groups.map(({ isEnd }) => isEnd)).toEqual([
    true,
    true,
  ]);
  expect(() => groupStates({ states, starts: [0], steps }, ["a", "c", "d"])).toThrow(
    /^This model has no value named c, d\. It has: a, b$/,
  );
});

/** A graph whose states are given and whose steps each run their own action. */
const graphWith = (states, steps) => ({ states: states.map(stateOf), starts: [0], steps });
/** A line of `count` states, moving one step at a time. */
const lineOf = (count, valuesAt) =>
  graphWith(
    Array.from({ length: count }, (_, at) => valuesAt(at)),
    Array.from({ length: count - 1 }, (_, at) => [at, at + 1, "next"]),
  );

test("draws only values with two to six choices", () => {
  expect(clearestGrouping(lineOf(6, (at) => ({ n: `${at}`, same: "0" }))).by).toEqual(["n"]);
  expect(clearestGrouping(lineOf(7, (at) => ({ n: `${at}` })))).toBeNull();
  expect(clearestGrouping(lineOf(3, () => ({ same: "0" })))).toBeNull();
});

test("draws at most eight boxes and fourteen arrows", () => {
  const zigzag = (at) => ({ a: `${at % 8 < 4 ? at % 8 : 7 - (at % 8)}`, b: `${Math.floor(at / 4)}` });
  const named = (count) => {
    const graph = lineOf(count, zigzag);
    graph.steps = graph.steps.map(([from, to]) => [from, to, from % 4 === 3 ? "turn" : `add${from}`]);
    return clearestGrouping(graph);
  };
  expect(named(8).by).toEqual(["a", "b"]);
  expect(named(9).by).toEqual(["a"]);
  const joined = (arrows) => {
    const pairs = [0, 1, 2, 3, 4].flatMap((from) =>
      [0, 1, 2, 3, 4].filter((to) => to !== from).map((to) => [from, to, "go"]),
    );
    return clearestGrouping(
      graphWith(
        [0, 1, 2, 3, 4].map((n) => ({ n: `${n}` })),
        pairs.slice(0, arrows),
      ),
    );
  };
  expect(joined(14).moves).toHaveLength(14);
  expect(joined(15)).toBeNull();
});

test("combines at most three values, and prefers the smallest picture that shows as much", () => {
  const flips = (names) =>
    graphWith(
      [{}, ...names.map((name) => ({ [name]: "1" }))].map((on) => ({
        ...Object.fromEntries(names.map((name) => [name, "0"])),
        ...on,
      })),
      names.map((name, at) => [0, at + 1, `flip${name}`]),
    );
  expect(clearestGrouping(flips(["a", "b", "c"])).by).toEqual(["a", "b", "c"]);
  expect(clearestGrouping(flips(["a", "b", "c", "d"])).by).toEqual(["a", "b", "c"]);
  expect(
    clearestGrouping(lineOf(3, (at) => ({ wide: `${at}`, small: `${Math.min(at, 1)}`, twin: `${Math.min(at, 1)}` })))
      .by,
  ).toEqual(["small"]);
});
