#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  capitalized,
  cardStyle,
  escapeHtml,
  filledRows,
  nameSentence,
  printCard,
  renderBlocks,
  row,
} from "./review-blocks.mjs";
import { DIAGRAM_STYLE, flowDiagram } from "./review-diagrams.mjs";

const EXTRACTOR = fileURLToPath(new URL("lean-extract.lean", import.meta.url));
const STANDARD_AXIOMS = new Set(["propext", "Classical.choice", "Quot.sound", "sorryAx"]);
const SHORT_BODY = { lines: 12, chars: 700 };

function parseExtract(text) {
  const lines = text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  return {
    decls: lines.filter((line) => line.name),
    kernelChecked: lines.find((line) => line.kernelChecked !== undefined)?.kernelChecked,
  };
}

function runTool(cwd, args) {
  const run = spawnSync("lake", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw Error(`Could not run lake: ${run.error.message}`);
  return run;
}

// why: Lake libraries usually have a root file named after them, such as `Eviction.lean`.
const rootModules = (dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".lean") && file !== "lakefile.lean")
    .map((file) => file.slice(0, -5));

function extractProject(dir, requested) {
  const modules = requested.length ? requested : rootModules(dir);
  const build = runTool(dir, ["build", ...modules]);
  if (build.status !== 0) throw Error(`Lean could not build ${dir}.\n${build.stdout}${build.stderr}`);
  const run = runTool(dir, ["env", "lean", "--run", EXTRACTOR, ...modules]);
  if (run.status !== 0) throw Error(`Lean could not read ${dir}.\n${run.stderr || run.stdout}`);
  return run.stdout;
}

const LEAN_WORDS = {
  le: "at most",
  lt: "below",
  ge: "at least",
  gt: "above",
  succ: "plus one",
  eq: "equals",
  ne: "differs",
};

const titleOf = (decl) => nameSentence(decl.name, LEAN_WORDS);

const usesOf = (decl) => [...new Set([...decl.statementUses, ...decl.proofUses])];

function reachable(byName, name) {
  const seen = new Set();
  const visit = (next) => {
    if (seen.has(next) || !byName.has(next)) return;
    seen.add(next);
    usesOf(byName.get(next)).forEach(visit);
  };
  visit(name);
  return [...seen].map((next) => byName.get(next));
}

const isEscape = (decl) => decl.kind === "axiom" || decl.extern || Boolean(decl.implementedBy);

// why: a sorry's source uses it directly, not through another project declaration.
const sorrySources = (byName, decls) =>
  decls
    .filter((decl) => decl.usesSorry && !usesOf(decl).some((dep) => byName.get(dep)?.usesSorry))
    .map((decl) => decl.name);

function trustOf(byName, decl) {
  const decls = reachable(byName, decl.name);
  const custom = decl.axioms.filter((axiom) => !STANDARD_AXIOMS.has(axiom));
  const escapes = decls.filter((dep) => dep !== decl && isEscape(dep)).map((dep) => dep.name);
  return { unfinished: sorrySources(byName, decls), assumes: [...new Set([...custom, ...escapes])] };
}

function theoremStatus(trust, kernelChecked) {
  if (trust.unfinished.length) return { status: "Unfinished", tone: "bad" };
  if (trust.assumes.length) return { status: "Rests on assumptions", tone: "warn" };
  if (kernelChecked === undefined) return { status: "Not rechecked", tone: "warn" };
  return { status: "Proven", tone: "good" };
}

const aboutRow = (decl) => row("About", "text", decl.doc ? [decl.doc.trim()] : []);

const unfinishedRow = (decl, sources) =>
  sources.includes(decl.name)
    ? row("Unfinished", "text", ["This proof uses sorry"])
    : row("Unfinished in", "names", sources);

function theoremBlock(byName, decl, kernelChecked) {
  const trust = trustOf(byName, decl);
  return {
    id: `lean:${decl.name}`,
    kind: "Theorem",
    title: titleOf(decl),
    ...theoremStatus(trust, kernelChecked),
    rows: filledRows([
      aboutRow(decl),
      row("Given", "code", decl.given),
      row("Promises", "code", [decl.promises]),
      row("Relies on", "names", usesOf(decl)),
      unfinishedRow(decl, trust.unfinished),
      row("Assumes", "names", trust.assumes),
    ]),
  };
}

const assumptionKind = (decl) => {
  if (decl.kind === "axiom") return "Axiom";
  return decl.extern ? "Extern" : "Implemented by";
};

function assumptionBlock(byName, decl) {
  const users = [...byName.values()].filter((other) => other !== decl && reachable(byName, other.name).includes(decl));
  const statement = decl.kind === "axiom" ? "Assumes" : "Returns";
  return {
    id: `lean:${decl.name}`,
    kind: assumptionKind(decl),
    title: titleOf(decl),
    status: "Trusted, not proven",
    tone: "warn",
    rows: filledRows([
      aboutRow(decl),
      row("Given", "code", decl.given),
      row(statement, "code", [decl.promises]),
      row("Runs instead", "names", decl.implementedBy ? [decl.implementedBy] : []),
      row("Used by", users.length ? "names" : "text", users.length ? users.map((user) => user.name) : ["Nothing yet"]),
    ]),
  };
}

const isShort = (body) => body.split("\n").length <= SHORT_BODY.lines && body.length <= SHORT_BODY.chars;

function definitionBlock(decl) {
  return {
    id: `lean:${decl.name}`,
    kind: decl.kind === "inductive" ? "Type" : "Definition",
    title: titleOf(decl),
    rows: filledRows([
      aboutRow(decl),
      row("Takes", "code", decl.given),
      row("Returns", "code", [decl.promises]),
      row("Body", "code", decl.body && isShort(decl.body) ? [decl.body] : []),
    ]),
  };
}

function leanBlocks(decls, kernelChecked) {
  const byName = new Map(decls.map((decl) => [decl.name, decl]));
  const theorems = decls.filter((decl) => decl.kind === "theorem");
  const assumptions = decls.filter(isEscape);
  const definitions = decls.filter((decl) => decl.kind !== "theorem" && !isEscape(decl));
  return [
    ...theorems.map((decl) => theoremBlock(byName, decl, kernelChecked)),
    ...assumptions.map((decl) => assumptionBlock(byName, decl)),
    ...definitions.map(definitionBlock),
  ];
}

/** Draws which declarations each theorem and definition relies on, so a shaky one shows what it holds up. */
function relianceMap(decls, blocks) {
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const nodes = decls.map((decl) => {
    const { id, title, kind, tone } = byId.get(`lean:${decl.name}`);
    return { id: decl.name, text: title, shape: kind === "Theorem" ? "box" : "round", tone };
  });
  const edges = decls.flatMap((decl) =>
    [...usesOf(decl), decl.implementedBy].filter(Boolean).map((used) => [decl.name, used]),
  );
  const tones = new Set(nodes.map(({ tone }) => tone));
  const colors = Object.entries({
    good: "green is proven",
    warn: "amber is trusted, not proven",
    bad: "red is unfinished",
  });
  const shown = colors.filter(([tone]) => tones.has(tone)).map(([, meaning]) => meaning);
  const legend = shown.length ? ` ${capitalized(shown.join(", "))}.` : "";
  const note = `An arrow means “relies on”. Square boxes are theorems.${legend}`;
  return `<h3>What relies on what</h3>${flowDiagram("lean:map", nodes, edges, { direction: "TD", note })}`;
}

function headline(blocks) {
  const theorems = blocks.filter((block) => block.kind === "Theorem");
  const count = (status) => theorems.filter((block) => block.status === status).length;
  const proven = count("Proven");
  if (!theorems.length) return { text: "No theorems to review", tone: "warn" };
  if (proven === theorems.length) return { text: `All ${proven} theorems are proven`, tone: "" };
  const parts = [`${proven} of ${theorems.length} theorems are proven`];
  if (count("Unfinished")) parts.push(`${count("Unfinished")} unfinished`);
  if (count("Rests on assumptions")) parts.push(`${count("Rests on assumptions")} rest on assumptions`);
  return { text: parts.join(", "), tone: count("Unfinished") ? "bad" : "warn" };
}

/**
 * Draws the review card from the extractor's output. With `earlier` blocks, it marks what changed since then.
 * @param {string} text
 * @param {{ source: string, earlier?: import("./review-blocks.mjs").ReviewBlock[] | null }} options
 */
export function extractCard(text, { source, earlier = null }) {
  const { decls, kernelChecked } = parseExtract(text);
  const blocks = leanBlocks(decls, kernelChecked);
  const { text: title, tone } = headline(blocks);
  const modules = [...new Set(decls.map((decl) => decl.module))].join(", ");
  const kernel =
    kernelChecked === undefined
      ? "Lean's kernel did not recheck these declarations"
      : `Lean's kernel rechecked ${kernelChecked} constants`;
  return `${cardStyle(DIAGRAM_STYLE)}<main>
<h2 class="${tone}">${escapeHtml(title)}</h2>
<p class="meta">${escapeHtml(source)} · ${escapeHtml(modules)} · ${kernel}</p>
<p class="limit" data-draugh-target="lean:scope">Lean checked the proofs. A person must still check that each statement and definition says the right thing.</p>
${relianceMap(decls, blocks)}
${renderBlocks(blocks, earlier)}
</main>`;
}

export const runLeanCard = () =>
  printCard(
    "node scripts/lean-card.mjs <lake project | extract.jsonl> [Module...] [--since <earlier card> | -] | draugh put <card> - --kind html",
    ([target, ...modules], earlier) => {
      const text = target.endsWith(".jsonl") ? readFileSync(target, "utf8") : extractProject(target, modules);
      return extractCard(text, { source: target, earlier });
    },
  );

if (import.meta.main) await runLeanCard();
