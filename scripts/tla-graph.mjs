import { check, compile, formatValue } from "tla";
import { listItems, readableValue, recordFields } from "./tla-values.mjs";

/**
 * @typedef {{ states: Map<string, string>[], starts: number[], steps: [from: number, to: number, action: string][] }} StateGraph
 * @typedef {{ by: string[], groups: { values: string[], isStart: boolean, isEnd: boolean }[], moves: { from: number, to: number, actions: string[] }[], actions: Set<string> }} GroupedGraph
 */

const GRAPH_SECONDS = 120;
const LIMITS = { values: 6, groups: 8, moves: 14, together: 3 };

/** Lists a value's smallest named parts, such as `picked.left` for `picked`, and `.length` for a list. */
function leaves(name, value) {
  const fields = recordFields(value);
  const items = listItems(value);
  if (items)
    return [
      [name, readableValue(value)],
      [`${name}.length`, String(items.length)],
    ];
  return fields ? [...fields].flatMap(([key, part]) => leaves(`${name}.${key}`, part)) : [[name, readableValue(value)]];
}

const stateValues = (state) =>
  new Map(
    Object.entries(state.getAlias() ?? state.getRecord()).flatMap(([name, value]) => leaves(name, formatValue(value))),
  );

/**
 * Runs the checker and records every state it reaches and every step between them. Returns null when the model is too
 * large to record in time or the checker's API can't run it.
 * @returns {Promise<StateGraph | null>}
 */
export async function stateGraph(file, source, seconds = GRAPH_SECONDS) {
  const spec = await compile({ source, fileName: file });
  const [ids, states, starts, steps] = [new Map(), [], [], []];
  const deadline = performance.now() + seconds * 1000;
  const idOf = (state) => {
    if (!ids.has(state.fingerprint)) ids.set(state.fingerprint, states.push(stateValues(state)) - 1);
    return ids.get(state.fingerprint);
  };
  const addStep = (from, to, action) => {
    if (performance.now() > deadline) throw Error("Out of time");
    steps.push([idOf(from), idOf(to), action.name]);
  };
  try {
    const addInitialState = (state) => starts.push(idOf(state));
    const result = await check({ ...spec, stateGraph: { addInitialState, addStep } });
    return result.status === "success" ? { states, starts, steps } : null;
  } catch {
    return null;
  }
}

/**
 * Merges states that share the same values for the names in `by`, and steps that join the same two groups.
 * @param {StateGraph} graph
 * @param {string[]} by
 * @returns {GroupedGraph}
 */
export function groupStates({ states, starts, steps }, by) {
  const unknown = by.filter((name) => !states.some((state) => state.has(name)));
  if (unknown.length) {
    const known = [...new Set(states.flatMap((state) => [...state.keys()]))];
    throw Error(`This model has no value named ${unknown.join(", ")}. It has: ${known.join(", ")}`);
  }
  const [ids, groups, moves] = [new Map(), [], new Map()];
  const groupOf = states.map((state) => {
    const values = by.map((name) => state.get(name) ?? "(not set)");
    const key = JSON.stringify(values);
    if (!ids.has(key)) ids.set(key, groups.push({ values, isStart: false, isEnd: false }) - 1);
    return ids.get(key);
  });
  for (const start of starts) groups[groupOf[start]].isStart = true;
  const moving = new Set(steps.filter(([from, to]) => from !== to).map(([from]) => from));
  states.forEach((_, state) => (groups[groupOf[state]].isEnd ||= !moving.has(state)));
  for (const [fromState, toState, action] of steps) {
    const [from, to] = [groupOf[fromState], groupOf[toState]];
    if (from === to) continue;
    const move = moves.get(`${from} ${to}`) ?? { from, to, actions: new Set() };
    move.actions.add(action);
    moves.set(`${from} ${to}`, move);
  }
  const merged = [...moves.values()].map((move) => ({ ...move, actions: [...move.actions].sort() }));
  return { by, groups, moves: merged, actions: new Set(merged.flatMap((move) => move.actions)) };
}

/** Lists the names whose values are few enough to draw a box for each. */
function drawableNames({ states }) {
  const values = new Map();
  for (const state of states)
    for (const [name, value] of state) values.set(name, (values.get(name) ?? new Set()).add(value));
  return [...values].filter(([, set]) => set.size > 1 && set.size <= LIMITS.values).map(([name]) => name);
}

const isReadable = ({ groups, moves }) => groups.length <= LIMITS.groups && moves.length <= LIMITS.moves;

const sizeOf = ({ by, groups, moves }) => by.length + groups.length + moves.length;

/** Prefers the grouping that shows the most actions, then the smallest one. */
const isClearer = (one, other) =>
  one.actions.size === other.actions.size ? sizeOf(one) < sizeOf(other) : one.actions.size > other.actions.size;

/**
 * Finds the one to three names that give the clearest picture of the model, or null if none fits on a card.
 * @param {StateGraph} graph
 * @returns {GroupedGraph | null}
 */
export function clearestGrouping(graph) {
  const names = drawableNames(graph);
  let best = null;
  const extend = (by, start) => {
    for (let index = start; index < names.length; index++) {
      const grouped = groupStates(graph, [...by, names[index]]);
      if (grouped.groups.length > LIMITS.groups) continue;
      if (isReadable(grouped) && (!best || isClearer(grouped, best))) best = grouped;
      if (by.length + 1 < LIMITS.together) extend(grouped.by, index + 1);
    }
  };
  extend([], 0);
  return best;
}
