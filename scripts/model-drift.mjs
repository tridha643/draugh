#!/usr/bin/env node
/**
 * Fails when either side of a recorded model and implementation comparison changes.
 *
 * `models/copies.json` names the code each model copies as `path#declaration`, or a whole file as `path`, with a hash
 * of what it said then. After comparing and fixing a model,
 * `--compared <model>` runs the checker and records the code as it is now.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

// The repo's TypeScript 7 has no parser API for scripts, so this borrows the TypeScript 6 the checker ships with.
const ts = createRequire(createRequire(import.meta.url).resolve("tla/package.json"))("@typescript/typescript6");

const COPIES = "models/copies.json";

/** Lists the tokens of some code, so formatting and comments don't count but text inside quotes does. */
function tokensOf(node, file) {
  if (ts.isJSDoc(node)) return [];
  const children = node.getChildren(file);
  return children.length ? children.flatMap((child) => tokensOf(child, file)) : [node.getText(file)].filter(Boolean);
}

/** Finds every declaration, method or property with this name, however deeply it is nested. */
function declarationsNamed(file, name) {
  const found = [];
  const visit = (node) => {
    const isNamed = node.name && [name, `#${name}`].includes(node.name.text);
    if (isNamed && (node.body || node.initializer || node.members)) found.push(node);
    else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Returns the code a reference names without comments or formatting, or null when it is gone. */
function codeAt(reference) {
  const [path, name] = reference.split("#");
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  if (!/\.[cm]?[jt]sx?$/.test(path)) return name ? null : text;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const nodes = name ? declarationsNamed(file, name) : [file];
  return nodes.map((node) => JSON.stringify(tokensOf(node, file))).join("\n") || null;
}

export function codeHash(reference) {
  const code = codeAt(reference);
  return code === null ? null : createHash("sha256").update(code).digest("hex").slice(0, 12);
}

/** Lists the references whose code changed or went missing since it was recorded. */
export const driftedReferences = (references) =>
  Object.entries(references)
    .map(([reference, hash]) => ({ reference, hash, now: codeHash(reference) }))
    .filter(({ hash, now }) => now !== hash);

/** Lists what must be compared again, one line for each reference. */
export const driftedCopies = (copies) =>
  Object.entries(copies).flatMap(([model, references]) =>
    driftedReferences(references).map(
      ({ reference, now }) => `${model}: ${reference} ${now === null ? "no longer exists" : "changed"}`,
    ),
  );

export const readCopies = () => JSON.parse(readFileSync(COPIES, "utf8"));

export const DRIFT_ADVICE = `Compare each model with the code it copies and fix the model if they differ. If the fixed model breaks a rule, the code has a bug, so keep the rule.
Then run: node scripts/model-drift.mjs --compared <model>`;

const modelPath = (name) => {
  if (name === "lean/Eviction") return "scripts/fixtures/lean-demo/Eviction.lean";
  if (name.startsWith("react/")) return `models/${name}.tla`;
  return `models/${name}.tla.ts`;
};

function importsCode(path) {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
  return file.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement)) return false;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) return false;
    const bindings = clause.namedBindings;
    if (!clause.name && ts.isNamedImports(bindings) && !bindings.elements.some((item) => !item.isTypeOnly))
      return false;
    const target = statement.moduleSpecifier.text;
    return target.startsWith("../") && existsSync(join(dirname(path), target));
  });
}

/** An imported transition is rechecked with its model. A copy needs a snapshot of both sides. */
export function unlinkedModels(copies) {
  const models = globSync("models/*.tla.ts").map((path) => basename(path, ".tla.ts"));
  for (const path of globSync("models/react/*.tla")) models.push(`react/${basename(path, ".tla")}`);
  if (existsSync(modelPath("lean/Eviction"))) models.push("lean/Eviction");
  return models.filter((name) => {
    const path = modelPath(name);
    const refs = copies[name];
    if (!refs) return !path.endsWith(".tla.ts") || !importsCode(path);
    return !refs[path] || !Object.keys(refs).some((ref) => ref !== path);
  });
}

function check(command, ...args) {
  const run = spawnSync(command, args, { stdio: "inherit" });
  if (run.status !== 0) throw Error("Nothing was recorded, because the checker failed.");
}

function checkModels(models) {
  const files = models.map(modelPath);
  const tla = files.filter((path) => path.endsWith(".tla.ts"));
  if (tla.length) check(process.execPath, "scripts/tla.mjs", ...tla);
  if (files.some((path) => path.endsWith(".tla"))) check(process.execPath, "models/react/check.mjs");
  if (files.some((path) => path.endsWith(".lean"))) check("pnpm", "lean:check");
}

function recordCompared(models) {
  const copies = readCopies();
  for (const model of models) {
    if (!copies[model]) throw Error(`${COPIES} has no entry for ${model}.`);
    for (const reference of [...Object.keys(copies[model]), modelPath(model)]) {
      const hash = codeHash(reference);
      if (hash === null) throw Error(`${reference} does not exist. Point ${model} at the code that replaced it.`);
      copies[model][reference] = hash;
    }
  }
  checkModels(models);
  writeFileSync(COPIES, `${JSON.stringify(copies, null, 2)}\n`);
}

export function runModelDrift([flag, ...models]) {
  if (flag === "--compared" && models.length) recordCompared(models);
  else {
    const copies = readCopies();
    const drifted = driftedCopies(copies);
    for (const name of unlinkedModels(copies))
      drifted.push(`${name}: missing model or implementation link in ${COPIES}`);
    if (drifted.length) {
      console.error(`${drifted.join("\n")}\n\n${DRIFT_ADVICE}`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) runModelDrift(process.argv.slice(2));
