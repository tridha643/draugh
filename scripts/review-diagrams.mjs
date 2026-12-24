import { render } from "pele";
import { escapeHtml, nameSentence } from "./review-blocks.mjs";

/** The style every diagram needs, mapping the card's theme onto the renderer's colors. */
export const DIAGRAM_STYLE = `
.diagram{margin:8px 0;overflow-x:auto;--pele-bg:transparent;--pele-fg:var(--color-text-primary);--pele-muted:var(--color-text-secondary);--pele-line:var(--color-text-secondary);--pele-surface:var(--color-background-secondary);--pele-surface-alt:var(--color-background-danger);--pele-border:var(--color-border-secondary);--pele-accent:var(--color-text-info);--pele-font:var(--font-sans);--pele-font-mono:var(--font-mono);--pele-radius:6px}
.diagram svg{display:block;margin:0 auto}
.diagram .pele-edge-label rect{fill:var(--color-background-primary)}
.diagram .good>:is(rect,path,polygon){fill:var(--color-background-success);stroke:var(--color-border-success)}
.diagram .warn>:is(rect,path,polygon){fill:var(--color-background-warning);stroke:var(--color-border-warning)}
.diagram .bad>:is(rect,path,polygon){fill:var(--color-background-danger);stroke:var(--color-border-danger)}`;

const SMALLEST_SCALE = 0.85;
const AND = new Intl.ListFormat("en");

/** Quotes text for a Mermaid label, where these characters would end the label or start markup. */
const label = (text) => text.replace(/[#"<>;:\\]/g, (char) => `#${char.codePointAt(0)};`);

/**
 * Renders Mermaid and lets a person mark each box by itself. `targets` maps a box's Mermaid id to its mark target.
 * A narrow card scrolls the picture sideways instead of shrinking its text until it can't be read.
 */
function diagram(target, source, note, targets) {
  const { svg } = render(source);
  const width = Number(svg.match(/ width="([\d.]+)"/)[1]);
  const markable = svg
    .replace("max-width:100%", `max-width:100%;min-width:${Math.round(width * SMALLEST_SCALE)}px`)
    .replace(/(<g class="pele-node[^"]*" data-id=")(\w+)"/g, (whole, start, id) =>
      targets.has(id) ? `${start}${id}" data-draugh-target="${escapeHtml(targets.get(id))}"` : whole,
    );
  return `<p class="meta">${escapeHtml(note)}</p><div class="diagram" data-draugh-target="${escapeHtml(target)}">${markable}</div>`;
}

const plainValue = (value) => value.replace(/^"(.*)"$/, "$1");

/**
 * Draws a UML state diagram of a grouped state graph, and says which actions it leaves out.
 * @param {string} target
 * @param {import("./tla-graph.mjs").GroupedGraph} graph
 * @param {string[]} actions
 */
export function stateDiagram(target, { by, groups, moves, actions: shown }, actions) {
  const lines = ["stateDiagram-v2"];
  const targets = new Map();
  groups.forEach(({ values, isStart, isEnd }, index) => {
    const texts = values.map((value, at) => `${by[at]}: ${plainValue(value)}`);
    targets.set(`s${index}`, `${target}:${texts.join(", ")}`);
    lines.push(`state "${texts.map(label).join("<br/>")}" as s${index}`);
    if (isStart) lines.push(`[*] --> s${index}`);
    if (isEnd) lines.push(`s${index} --> [*]`);
  });
  for (const { from, to, actions: names } of moves)
    lines.push(`s${from} --> s${to} : ${names.map((name) => label(nameSentence(name))).join("<br/>or ")}`);
  const hidden = actions.filter((name) => !shown.has(name)).map((name) => nameSentence(name));
  const note = [
    `Shows only ${AND.format(by)}. Each arrow is a step the checker took.`,
    groups.some((group) => group.isEnd) ? "The ringed dot marks where a run can stop." : "",
    hidden.length ? `Not shown, because they never change these values: ${hidden.join(", ")}.` : "",
  ];
  return diagram(target, lines.join("\n"), note.filter(Boolean).join(" "), targets);
}

/**
 * Draws boxes joined by arrows, coloring those with a tone.
 * @param {string} target
 * @param {{ id: string, text: string, isRound?: boolean, tone?: string }[]} nodes
 * @param {[from: string, to: string][]} edges
 * @param {{ direction?: "LR", note: string }} options runs top-down without a `direction`
 */
export function flowDiagram(target, nodes, edges, { direction = "", note }) {
  const ids = new Map(nodes.map(({ id }, index) => [id, `n${index}`]));
  const targets = new Map(nodes.map(({ id }, index) => [`n${index}`, `${target}:${id}`]));
  const lines = [`flowchart ${direction}`];
  for (const { id, text, isRound, tone } of nodes) {
    const [open, close] = isRound ? ['(["', '"])'] : ['["', '"]'];
    lines.push(`${ids.get(id)}${open}${label(text)}${close}${tone ? `:::${tone}` : ""}`);
  }
  for (const [from, to] of edges) if (ids.has(from) && ids.has(to)) lines.push(`${ids.get(from)} --> ${ids.get(to)}`);
  return diagram(target, lines.join("\n"), note, targets);
}

/**
 * Draws a UML sequence diagram with a lane for each actor, ending in what went wrong.
 * @param {string} target
 * @param {{ actor: string, text: string, changes: string[] }[]} messages
 * @param {string} ending
 */
export function sequenceDiagram(target, messages, ending) {
  const actors = [...new Set(messages.map(({ actor }) => actor))];
  const lines = ["sequenceDiagram", ...actors.map((actor, index) => `participant a${index} as ${label(actor)}`)];
  lines.push("participant model as Shared state");
  messages.forEach(({ actor, text, changes }, index) => {
    const lane = `a${actors.indexOf(actor)}`;
    lines.push(`${lane}->>model: ${index + 1}. ${label(text)}`);
    if (changes.length) lines.push(`model-->>${lane}: ${changes.map(label).join("<br/>")}`);
  });
  lines.push(`Note over a0,model: ${label(ending)}`);
  const note = "Read from the top. Dashed arrows show how the values the rule reads changed.";
  return diagram(target, lines.join("\n"), note, new Map());
}
