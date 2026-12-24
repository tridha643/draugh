#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { compile, parseConfig } from "tla";
import {
  capitalized,
  cardStyle,
  escapeHtml,
  inlineCode,
  nameSentence,
  printCard,
  renderBlocks,
} from "./review-blocks.mjs";
import { driftedReferences, readCopies } from "./model-drift.mjs";
import { DIAGRAM_STYLE, flowDiagram, sequenceDiagram, stateDiagram } from "./review-diagrams.mjs";
import { modelBlocks } from "./tla-blocks.mjs";
import { clearestGrouping, groupStates, stateGraph } from "./tla-graph.mjs";
import { readableValue, recordFields } from "./tla-values.mjs";

const VIEWS = JSON.parse(readFileSync(new URL("../models/views.json", import.meta.url), "utf8"));

/** Lists the smallest parts that differ, such as `handovers.m1` instead of all of `handovers`. */
export function valueChanges(name, before, after) {
  if (before === after) return [];
  const [old, now] = [recordFields(before), recordFields(after)];
  if (!old || !now || [...old.keys()].join() !== [...now.keys()].join())
    return [{ name, before: readableValue(before), after: readableValue(after) }];
  return [...now].flatMap(([key, value]) => valueChanges(`${name}.${key}`, old.get(key), value));
}

function traceStep(text) {
  const [header, ...lines] = text.trim().split("\n");
  const variables = lines.join("\n").split(/\n(?=(?:\/\\ )?\w+ = )/);
  return {
    action: readableValue(header.match(/<([^]*?) line \d+, col /)?.[1] ?? "Start"),
    values: new Map(variables.map((variable) => variable.replace(/^\/\\ /, "").split(/ = ([^]*)/, 2))),
  };
}

const loopEnding = (stops, returnsTo) => {
  if (stops) return "The model can stay like this forever. Anything it must still do changes nothing.";
  return returnsTo ? `The run then goes back to step ${returnsTo - 1} and repeats forever.` : "";
};

/** Reads the checker's `-tool` output, where each message has a TLC code. 2217 is a step and 2107 a bad start. */
export function parseVerdict(output) {
  const messages = Array.from(output.matchAll(/STARTMSG (\d+):\d @!@!@\n([^]*?)\n@!@!@ENDMSG/g), (match) =>
    match.slice(1),
  );
  const texts = messages.map(([, text]) => text);
  const find = (pattern) => texts.map((text) => text.match(pattern)).find(Boolean)?.[1];
  return {
    brokenRule: find(/^(?:Invariant|Temporal property) (\w+) (?:is|was) violated/),
    steps: messages.filter(([code]) => code === "2217" || code === "2107").map(([, text]) => traceStep(text)),
    ending: loopEnding(find(/^(\d+): Stuttering/), find(/^(\d+): Back to state/)),
    states: Number(find(/(\d+) distinct states found, \d+ states left/)),
    depth: Number(find(/^The depth of the complete state graph search is (\d+)/)),
  };
}

/** Runs the same checker CLI as `pnpm tla`. `-fp 0` picks the same trace each time, so pinned notes keep their step. */
function checkModel(file) {
  const cli = join(dirname(createRequire(import.meta.url).resolve("tla/package.json")), "dist", "cli.js");
  const run = spawnSync(process.execPath, [cli, file, "-noTE", "-tool", "-fp", "0"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const verdict = parseVerdict(run.stdout);
  if (run.status !== 0 && !verdict.brokenRule)
    throw Error(`The checker could not check ${file}.\n${run.stderr || run.stdout}`);
  return verdict;
}

/** Splits the comment that opens a model into what it covers and what it says it leaves out. */
function modelScope(source) {
  const comment = source.match(/^(?:\/\*\*[^]*?\*\/|(?:\/\/.*\n)+)/)?.[0] ?? "";
  const text = comment
    .replace(/^\s*(?:\/\*\*|\*\/|\*|\/\/(?: why:)?)|\*\/$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  const [covers, omits = ""] = text.split(/(?:Not checked|Left out): /);
  return { covers: capitalized(covers.trim()), omits };
}

const changeRow = ({ name, before, after }) => {
  const old = before === undefined ? "" : `<s>${escapeHtml(before)}</s> → `;
  return `<div><dt>${escapeHtml(name)}</dt> <dd>${old}<b>${escapeHtml(after)}</b></dd></div>`;
};

const stateRows = (values) =>
  Array.from(values, ([name, value]) => changeRow({ name, after: readableValue(value) })).join("");

function stepRow(target, step, previous) {
  const changes = previous
    ? [...step.values]
        .flatMap(([name, value]) => valueChanges(name, previous.values.get(name), value))
        .map(changeRow)
        .join("")
    : stateRows(step.values);
  return `<li data-draugh-target="${target}"><code>${escapeHtml(step.action)}</code><dl>${changes || "No change"}</dl></li>`;
}

const STYLE = cardStyle(`
.trace b{font-weight:500}.trace dt,.trace s,summary{color:var(--color-text-secondary)}summary{font-size:12px}
pre,.trace dl{font:13px/1.5 var(--font-mono)}pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
ol{list-style:none;margin:0;padding:0}li{padding:0 0 14px 34px;position:relative;counter-increment:step}ol{counter-reset:step -1}
li::before{content:counter(step);position:absolute;left:0;top:0;width:22px;height:22px;border-radius:50%;font-size:12px;line-height:22px;text-align:center;background:var(--color-background-secondary)}
li:not(:last-child)::after{content:"";position:absolute;left:11px;top:24px;bottom:2px;border-left:1px solid var(--color-border-secondary)}
li:last-child::before{color:var(--color-text-danger);background:var(--color-background-danger)}
.trace dl{margin:2px 0 0}.trace dl div{padding-left:16px;text-indent:-16px}.trace dt,.trace dd{display:inline;margin:0;overflow-wrap:anywhere}.trace dt{margin-right:6px}.trace s{text-decoration:none}${DIAGRAM_STYLE}`);

function traceView(target, { steps, ending }) {
  const trace = steps.map((step, index) => stepRow(`${target}:step:${index}`, step, steps[index - 1])).join("");
  return `<div class="trace"><h3>Every step</h3><ol>${trace}</ol>${ending && `<p>${ending}</p>`}<details><summary>All values at the end</summary><dl data-draugh-target="${target}:end">${stateRows(steps.at(-1).values)}</dl></details></div>`;
}

const valuesOf = (block, label) => block.rows.find((row) => row.label === label)?.values ?? [];
const nameIn = (block) => block.id.split(":").at(-1);

/** Splits `pickMarks("left")` into the lane that took the step, named after its first parameter, and the action. */
function laneOf(blocks, action) {
  const [, name, value] = action.match(/^(\w+)(?:\("?([^",)]*)"?.*\))?$/) ?? [null, action];
  const block = blocks.find((one) => one.kind === "Action" && nameIn(one) === name);
  const param = block && valuesOf(block, "Takes")[0]?.split(":")[0];
  return { actor: value && param ? `${capitalized(param)} ${value}` : "Other steps", text: nameSentence(name) };
}

/** Draws the trace as a sequence diagram when it has two or more lanes, showing only values the broken rule reads. */
function breakDiagram(target, blocks, rule, steps) {
  const read = new Set(valuesOf(rule, "Reads"));
  const messages = steps.slice(1).map((step, index) => {
    const before = steps[index].values;
    const changes = [...step.values]
      .filter(([name]) => read.has(name))
      .flatMap(([name, value]) => valueChanges(name, before.get(name), value))
      .map((change) => `${change.name}: ${change.before} → ${change.after}`);
    return { ...laneOf(blocks, step.action), changes };
  });
  if (new Set(messages.map(({ actor }) => actor)).size < 2) return "";
  return `<h3>How it breaks</h3>${sequenceDiagram(`${target}:break`, messages, `Broken: ${rule.title}`)}`;
}

/** Draws which actions change which state, and which rules read it. */
function effectsMap(target, blocks) {
  const [actions, rules] = ["Action", "Rule"].map((kind) => blocks.filter((block) => block.kind === kind));
  const idOf = (block) => block.id.slice(target.length + 1);
  const writes = actions.flatMap((block) => valuesOf(block, "Changes").map((name) => [idOf(block), `state:${name}`]));
  const reads = rules.flatMap((block) => valuesOf(block, "Reads").map((name) => [`state:${name}`, idOf(block)]));
  const state = [...new Set([...writes.map(([, id]) => id), ...reads.map(([id]) => id)])];
  const nodes = [
    ...actions.map((block) => ({ id: idOf(block), text: block.title, shape: "round" })),
    ...state.map((id) => ({ id, text: id.slice("state:".length) })),
    ...rules.map((block) => ({ id: idOf(block), text: block.title, tone: block.tone })),
  ];
  const holds = rules.some((block) => block.tone === "good") ? " Green rules hold." : " The red rule is broken.";
  const note = `Actions on the left change the state in the middle. Rules on the right read it.${holds}`;
  return `<h3>What touches what</h3>${flowDiagram(`${target}:map`, nodes, [...writes, ...reads], { direction: "LR", note })}`;
}

const NO_GROUPING = "No two or three values sum this model up, so there is no state diagram. Pass --by to choose some.";
const NO_GRAPH = "The checker could not list every state of this model in time, so there is no state diagram.";

function behaviorView(target, blocks, graph, by) {
  const actions = blocks.filter((block) => block.kind === "Action").map(nameIn);
  const grouped = graph && (by.length ? groupStates(graph, by) : clearestGrouping(graph));
  const view = grouped
    ? stateDiagram(`${target}:states`, grouped, actions)
    : `<p class="meta">${graph ? NO_GROUPING : NO_GRAPH}</p>`;
  return `<h3>How it moves</h3>${view}`;
}

/** Names the code a model copies, and which of it has changed since the two were last compared. */
function copiedCode(target, copies) {
  if (!copies) return "";
  const drifted = new Set(driftedReferences(copies).map(({ reference }) => reference));
  const names = Object.keys(copies).map(
    (reference) => `<code>${escapeHtml(reference)}</code>${drifted.has(reference) ? " (changed since)" : ""}`,
  );
  const tone = drifted.size ? "limit" : "meta";
  return `<p class="${tone}" data-draugh-target="${target}:copies">Last compared with ${names.join(", ")}</p>`;
}

function headlineOf(blocks, { brokenRule, steps }) {
  const rules = blocks.filter((block) => block.kind === "Rule");
  if (!brokenRule)
    return `<h2>${rules.length === 1 ? "The rule holds" : `${rules.length === 2 ? "Both" : `All ${rules.length}`} rules hold`}</h2>`;
  const { title } = rules.find((block) => nameIn(block) === brokenRule);
  const count = steps.length - 1;
  const when = count ? `, after ${count} step${count === 1 ? "" : "s"}` : ", from the start";
  return `<h2 class="bad">Broken: ${escapeHtml(title[0].toLowerCase() + title.slice(1) + when)}</h2>`;
}

/** Draws the bug and its rule before the map when a rule breaks, or how the model moves when every rule holds. */
function modelView({ target, blocks, verdict, earlier, graph, by }) {
  const map = effectsMap(target, blocks);
  const heading = "<h3>Rules, state and actions</h3>";
  if (!verdict.brokenRule)
    return `${behaviorView(target, blocks, graph, by)}${map}${heading}${renderBlocks(blocks, earlier)}`;
  const id = `${target}:rule:${verdict.brokenRule}`;
  const brokenFirst = blocks.toSorted((a, b) => (b.id === id) - (a.id === id));
  const after = { [id]: traceView(target, verdict) + map + heading };
  return breakDiagram(target, blocks, brokenFirst[0], verdict.steps) + renderBlocks(brokenFirst, earlier, after);
}

/** Draws the card from what the checker found, so it needs no checker itself. */
export function renderCard({ file, source, rules, verdict, copies, graph = null, earlier = null, by = [] }) {
  const { brokenRule, states, depth } = verdict;
  const model = basename(file, ".tla.ts");
  const target = `tla:${model}`;
  const { covers, omits } = modelScope(source);
  const size = depth ? ` · ${states} states found · up to ${depth - 1} steps deep` : "";
  const blocks = modelBlocks(source, { model, rules, brokenRule });
  return `${STYLE}<main>
${headlineOf(blocks, verdict)}
<p class="meta">${escapeHtml(basename(file))}${size}</p>
${covers && `<p data-draugh-target="${target}:about">${inlineCode(covers)}</p>`}
<p class="limit" data-draugh-target="${target}:scope">This checks the model, not the code.${omits && ` The model leaves out: ${inlineCode(omits)}`}</p>
${copiedCode(target, copies)}
${modelView({ target, blocks, verdict, earlier, graph, by })}
<details><summary>Model source</summary><pre>${escapeHtml(source)}</pre></details>
</main>`;
}

/**
 * Renders the card for a model. With `earlier` blocks from a past card, it marks what changed since. `by` names the
 * values its state diagram draws a box for, such as `picked.left`. Without it, `models/views.json` can name them, and
 * otherwise the clearest ones are picked.
 */
export async function modelCard(file, { earlier = null, by = VIEWS[basename(file, ".tla.ts")] ?? [] } = {}) {
  const source = readFileSync(file, "utf8");
  const spec = await compile({ source, fileName: file });
  const { invariants, properties } = parseConfig(spec.config);
  const verdict = checkModel(file);
  const graph = verdict.brokenRule ? null : await stateGraph(file, source);
  const copies = readCopies()[basename(file, ".tla.ts")];
  return renderCard({ file, source, rules: [...invariants, ...properties], verdict, copies, graph, earlier, by });
}

export const runModelCard = () =>
  printCard(
    "node scripts/tla-card.mjs <model.tla.ts> [--by <value>,<value>] [--since <earlier card> | -] | draugh put <card> - --kind html",
    ([file, flag, names], earlier) => modelCard(file, { earlier, by: flag === "--by" ? names.split(",") : undefined }),
  );

if (import.meta.main) await runModelCard();
