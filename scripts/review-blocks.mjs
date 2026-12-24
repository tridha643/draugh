import { readFileSync } from "node:fs";

/**
 * @typedef {{ label: string, style: "code" | "names" | "text", values: string[] }} BlockRow
 * @typedef {{ id: string, kind: string, title: string, status?: string, tone?: "good" | "bad" | "warn", rows: BlockRow[] }} ReviewBlock
 */

const DATA_OPEN = '<script type="application/json" id="review-blocks">';

export const escapeHtml = (text) =>
  String(text).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);

export const inlineCode = (text) => escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

export const capitalized = (text) => text.slice(0, 1).toUpperCase() + text.slice(1);

/** Turns `evictCount_le` into "Evict count at most", swapping any word listed in `meanings`. */
export const nameSentence = (name, meanings = {}) => {
  const words = name
    .replace(/[a-z0-9](?=[A-Z])|[A-Z](?=[A-Z][a-z])/g, "$& ")
    .toLowerCase()
    .split(/[._\s]+/);
  return capitalized(
    words
      .filter(Boolean)
      .map((word) => meanings[word] ?? word)
      .join(" "),
  );
};

/** @returns {BlockRow} */
export const row = (label, style, values) => ({ label, style, values });
export const filledRows = (rows) => rows.filter(({ values }) => values.length);

/** Reads the blocks an earlier card was drawn from, so the next card can show what changed. */
export function blocksInCard(card) {
  const start = card.indexOf(DATA_OPEN);
  if (start < 0) throw Error("The earlier card has no review blocks to compare with.");
  return JSON.parse(card.slice(start + DATA_OPEN.length, card.indexOf("</script>", start)));
}

/** Loads the card named by `--since`, where `-` means standard input. */
const earlierBlocks = (path) => (path ? blocksInCard(readFileSync(path === "-" ? 0 : path, "utf8")) : null);

/** Runs a card script: draws the card from the command line's arguments and prints it, or prints why it can't. */
export async function printCard(usage, draw) {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf("--since");
    const since = at < 0 ? null : (args.splice(at, 2)[1] ?? "");
    if (!args[0] || since === "") throw Error(`Usage: ${usage}`);
    process.stdout.write(await draw(args, earlierBlocks(since)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

/** Counts, for every pair of positions, how many values the two versions still share in order from there on. */
function sharedCounts(before, values) {
  const counts = Array.from({ length: before.length + 1 }, () => new Array(values.length + 1).fill(0));
  for (let old = before.length - 1; old >= 0; old--)
    for (let now = values.length - 1; now >= 0; now--)
      counts[old][now] =
        before[old] === values[now]
          ? counts[old + 1][now + 1] + 1
          : Math.max(counts[old + 1][now], counts[old][now + 1]);
  return counts;
}

/** Finds the longest run of values both versions share in order, as pairs of positions. */
function sharedPairs(before, values) {
  const counts = sharedCounts(before, values);
  const pairs = [];
  let [old, now] = [0, 0];
  while (counts[old][now] > 0) {
    if (before[old] === values[now]) pairs.push([old++, now++]);
    else if (counts[old + 1][now] === counts[old][now]) old++;
    else now++;
  }
  return pairs;
}

/** Lists a row's values, striking out what went and marking what came, including moved and repeated values. */
function markedValues(values, before) {
  const marked = [];
  let [old, now] = [0, 0];
  for (const [oldEnd, nowEnd] of [...sharedPairs(before, values), [before.length, values.length]]) {
    marked.push(...before.slice(old, oldEnd).map((text) => ["s", text]));
    marked.push(...values.slice(now, nowEnd).map((text) => ["ins", text]));
    if (nowEnd < values.length) marked.push(["span", values[nowEnd]]);
    [old, now] = [oldEnd + 1, nowEnd + 1];
  }
  return marked;
}

function rowView({ label, style, values }, old) {
  const marked = old ? markedValues(values, old.values) : values.map((text) => ["span", text]);
  const show = style === "text" ? inlineCode : escapeHtml;
  const views = marked.map(([tag, text]) => `<${tag} class="${style}">${show(text)}</${tag}>`);
  return `<div class="row"><dt>${escapeHtml(label)}</dt><dd>${views.join("")}</dd></div>`;
}

/** Pairs each row with its earlier version, keeping rows that have since gone. */
function rowPairs(block, old) {
  const earlier = new Map(old?.rows.map((row) => [row.label, row]));
  const labels = new Set(block.rows.map((row) => row.label));
  const empty = { values: [] };
  return [
    ...block.rows.map((row) => [row, old && (earlier.get(row.label) ?? empty)]),
    ...[...earlier.values()].filter((row) => !labels.has(row.label)).map((row) => [{ ...row, values: [] }, row]),
  ];
}

const contentOf = ({ title, rows }) => JSON.stringify([title, rows]);

const changeLabel = (block, old) => {
  if (!old) return "New";
  return contentOf(block) === contentOf(old) ? "" : "Changed";
};

const statusLabel = (block, old) => [...new Set([old?.status, block.status])].filter(Boolean).join(" → ");

function blockView(block, old, change) {
  const status = statusLabel(block, old);
  const rows = rowPairs(block, old).map(([row, before]) => rowView(row, before));
  return `<section class="block ${block.tone ?? ""}${change && " changed"}" data-draugh-target="${escapeHtml(block.id)}">
<header><strong>${escapeHtml(block.title)}</strong><span><i>${escapeHtml(block.kind)}</i>${status && `<b>${escapeHtml(status)}</b>`}${change && `<em>${change}</em>`}</span></header>
<dl>${rows.join("")}</dl></section>`;
}

const STYLE = `
main{max-width:720px;font-size:14px;line-height:1.5}h2{font-size:18px;font-weight:500;margin:0}h2.bad{color:var(--color-text-danger)}h2.warn{color:var(--color-text-warning)}
h3{font-size:14px;font-weight:500;margin:20px 0 8px}p{margin:0 0 8px}code{font:13px/1.5 var(--font-mono)}.meta{font-size:12px;color:var(--color-text-secondary)}
.limit{margin:12px 0;padding:8px 12px;border-radius:8px;color:var(--color-text-warning);background:var(--color-background-warning)}
.block{padding:10px 12px;margin:8px 0;border:1px solid var(--color-border-tertiary);border-radius:8px}
.block.warn{border-color:var(--color-border-warning)}.block.bad{border-color:var(--color-border-danger)}.block.changed{border-color:var(--color-border-info)}
.block header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 12px}.block strong,.block header b{font-weight:500}
.block header span{display:flex;gap:10px;font-size:12px;color:var(--color-text-secondary)}.block i,.block em{font-style:normal}.block em{color:var(--color-text-info)}
.good header b{color:var(--color-text-success)}.bad header b{color:var(--color-text-danger)}.warn header b{color:var(--color-text-warning)}
.block dl{margin:0}.row{display:grid;grid-template-columns:128px minmax(0,1fr);gap:0 12px;margin-top:4px}.row dt{font-size:13px;color:var(--color-text-secondary)}.row dd{margin:0}
.row .code{display:block;font:13px/1.5 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere}.row .text{display:block}
.row .names{display:inline-block;font:12px/1.5 var(--font-mono);padding:0 8px;margin:1px 4px 2px 0;border:1px solid var(--color-border-secondary);border-radius:99px;overflow-wrap:anywhere}
.row s{color:var(--color-text-secondary)}.row ins{text-decoration:none;color:var(--color-text-info)}
@media(max-width:460px){.row{grid-template-columns:minmax(0,1fr)}}`;

/** The style every card shares, followed by a card's own rules. */
export const cardStyle = (own = "") => `<style>${STYLE}${own}\n</style>`;

/**
 * Draws blocks and embeds their data. With `earlier`, it also marks new and changed blocks and lists removed ones.
 * @param {ReviewBlock[]} blocks
 * @param {ReviewBlock[] | null} earlier
 * @param {Record<string, string>} after HTML to place after a block, by block id
 */
export function renderBlocks(blocks, earlier = null, after = {}) {
  const old = new Map(earlier?.map((block) => [block.id, block]));
  const ids = new Set(blocks.map((block) => block.id));
  const removed = (earlier ?? []).filter((block) => !ids.has(block.id));
  const data = JSON.stringify(blocks).replaceAll("<", "\\u003c");
  const views = blocks.map((block) => {
    const before = old.get(block.id);
    return blockView(block, before, earlier ? changeLabel(block, before) : "") + (after[block.id] ?? "");
  });
  return `${DATA_OPEN}${data}</script>
${views.join("\n")}
${removed.length ? `<p class="meta">Removed since the last review: ${removed.map((block) => escapeHtml(block.title)).join(", ")}</p>` : ""}`;
}
