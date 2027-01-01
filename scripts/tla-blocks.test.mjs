import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compile, parseConfig } from "tla";
import { expect, test } from "vitest";
import { modelBlocks } from "./tla-blocks.mjs";

const ts = createRequire(createRequire(import.meta.url).resolve("tla/package.json"))("@typescript/typescript6");

const blocksOf = (source, rules, brokenRule) => modelBlocks(source, { model: "m", rules, brokenRule });
const block = (blocks, id) => blocks.find((each) => each.id === `tla:m:${id}`);
const rowOf = (found, label) => found.rows.find((each) => each.label === label)?.values;

/** Splits code into words and symbols, leaving out comments and the brackets and keywords a block may restyle. */
const tokens = (text) =>
  text
    .replace(/\/\/[^\n]*|\/\*[^]*?\*\//g, "")
    .match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\w+|[^\s\w(){};,]/g)
    .filter((token) => !["if", "else", "return"].includes(token));

const inOrder = (needles, haystack) => {
  let at = 0;
  return needles.every((needle) => (at = haystack.indexOf(needle, at) + 1) > 0);
};

function actionBodies(source) {
  const file = ts.createSourceFile("model.ts", source, ts.ScriptTarget.Latest, true);
  const functions = file.statements.flatMap((statement) =>
    ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.map(({ name, initializer }) => [name.getText(), initializer])
      : [[statement.name?.getText(), statement]],
  );
  return new Map(
    functions.filter(([, node]) => node && ts.isFunctionLike(node)).map(([name, node]) => [name, node.body]),
  );
}

test("shows every statement of every action in every model, in order", async () => {
  const files = globSync("models/*.tla.ts");
  expect(files.length).toBeGreaterThan(40);
  await Promise.all(
    files.map(async (file) => {
      const source = readFileSync(file, "utf8");
      const { invariants, properties } = parseConfig((await compile({ source, fileName: file })).config);
      const bodies = actionBodies(source);
      const actions = blocksOf(source, [...invariants, ...properties]).filter((each) => each.kind === "Action");
      expect(actions.length, file).toBeGreaterThan(0);
      for (const action of actions) {
        const body = bodies.get(action.id.split(":").at(-1));
        const statements = ts.isBlock(body) ? body.statements : [body];
        const shown = tokens(action.rows.flatMap((each) => each.values).join("\n"));
        for (const statement of statements)
          expect(inOrder(tokens(statement.getText()), shown), `${file} ${action.id}: ${statement.getText()}`).toBe(true);
        expect(
          inOrder(
            statements.flatMap((statement) => tokens(statement.getText())),
            shown,
          ),
          action.id,
        ).toBe(true);
      }
    }),
  );
}, 60_000);

test("keeps statements it does not recognise as their code", () => {
  const source = `let heard: number[] = [];
let head = 2;
export const poll = () => {
  for (let seq = 1; seq <= head; seq += 1) heard = [...heard, seq];
  while (heard.length > 2) heard.pop();
  try { head = 3; } catch { head = 0; }
};
export const allHeard = () => heard.length <= head;
`;
  const does = rowOf(block(blocksOf(source, ["allHeard"]), "action:poll"), "Does");
  expect(does).toEqual([
    "for (let seq = 1; seq <= head; seq += 1) heard = [...heard, seq]",
    "while (heard.length > 2) heard.pop()",
    "try { head = 3; } catch { head = 0; }",
  ]);
  expect(rowOf(block(blocksOf(source, ["allHeard"]), "action:poll"), "Changes")).toEqual(["heard", "head"]);
});

test("keeps each condition above what it controls", () => {
  const source = `let door = "shut";
let knocks = 0;
export const knock = (loud: boolean) => {
  if (door === "open") return;
  knocks += 1;
  if (loud) {
    if (knocks > 2) door = "open";
    else {
      door = "ajar";
      return;
    }
  } else if (knocks > 5) door = "open";
  else knocks = 0;
};
export const fewKnocks = () => knocks < 9;
`;
  const knock = block(blocksOf(source, ["fewKnocks"]), "action:knock");
  expect(rowOf(knock, "Takes")).toEqual(["loud: boolean"]);
  expect(rowOf(knock, "Stops if")).toEqual(['door === "open"']);
  expect(rowOf(knock, "Does")).toEqual([
    "knocks += 1",
    'if loud\n  if knocks > 2\n    door = "open"\n  else\n    door = "ajar"\n    stop\nelse if knocks > 5\n  door = "open"\nelse\n  knocks = 0',
  ]);
});

test("splits rules and names who can break them, following helpers", () => {
  const source = `let a = 0;
let b = 0;
let c = 0;
const total = () => a + b;
const bump = () => { b += 1; };
/** @fair */
export const raiseA = () => { a += 1; };
export const raiseB = () => bump();
export const raiseC = () => { c = 1; };
export const small = () => total() < 3 && (c < 2 && a >= 0);
/** @leadsTo isDone */
export const isStarted = () => a > 0;
function isDone() {
  return c === 1;
}
`;
  const blocks = blocksOf(source, ["small", "isStarted"], "small");
  expect(blocks.map((each) => each.kind)).toEqual([
    "Rule",
    "Rule",
    "State",
    "Action",
    "Action",
    "Action",
    "Definitions",
  ]);
  const small = block(blocks, "rule:small");
  expect(small).toMatchObject({ title: "Small", status: "Broken", tone: "bad" });
  expect(rowOf(small, "Always")).toEqual(["total() < 3", "c < 2", "a >= 0"]);
  expect(rowOf(small, "Depends on")).toEqual(["Raise a", "Raise b", "Raise c"]);
  expect(rowOf(small, "Uses")).toEqual(["total"]);
  const leads = block(blocks, "rule:isStarted");
  expect(leads).toMatchObject({ title: "Is done, once is started", status: "Not checked past this bug" });
  expect(leads.tone).toBeUndefined();
  expect(rowOf(leads, "Once")).toEqual(["a > 0"]);
  expect(rowOf(leads, "Then eventually")).toEqual(["c === 1"]);
  expect(rowOf(leads, "Depends on")).toEqual(["Raise a", "Raise c"]);
  expect(rowOf(block(blocks, "action:raiseA"), "Fairness")).toEqual(["Must run in the end if it stays able to"]);
  expect(rowOf(block(blocks, "action:raiseB"), "Changes")).toEqual(["b"]);
  expect(rowOf(block(blocks, "definitions"), "bump")).toEqual(["const bump = () => { b += 1; }"]);
  expect(rowOf(block(blocks, "state"), "a")).toEqual(["0"]);
});

test("does not claim who can break a rule through code it cannot see", () => {
  const source = `import { makeQueue } from "./queue.ts";
let size = 0;
const queue = makeQueue(() => { size += 1; });
export const push = () => queue.add();
export const reset = () => { size = 0; };
export const fits = () => size < 3;
export const opaque = () => queue.ok();
`;
  const blocks = blocksOf(source, ["fits", "opaque"]);
  const fits = block(blocks, "rule:fits");
  expect(rowOf(fits, "Depends on")).toEqual(["Reset"]);
  expect(rowOf(fits, "Might depend on")).toEqual(["Push"]);
  expect(rowOf(block(blocks, "rule:opaque"), "Depends on")).toBeUndefined();
  expect(rowOf(block(blocks, "action:push"), "Calls outside the model")).toEqual(["queue.add(…)"]);
  expect(rowOf(block(blocks, "definitions"), "Imports")).toEqual(['import { makeQueue } from "./queue.ts"']);
});

test("reads each kind of temporal rule", () => {
  const source = `let n = 0;
export const step = () => { n = n === 2 ? 0 : n + 1; };
/** @always */
export const neverJumps = (before: { n: number }) => n === 0 || n === before.n + 1;
/** @eventually */
export const reachesTwo = () => n === 2;
/** @alwaysEventually */
export const returnsToZero = () => n === 0;
`;
  const blocks = blocksOf(source, ["neverJumps", "reachesTwo", "returnsToZero"]);
  expect(rowOf(block(blocks, "rule:neverJumps"), "Every step")).toEqual(["n === 0 || n === before.n + 1"]);
  expect(rowOf(block(blocks, "rule:neverJumps"), "Takes")).toEqual(["before: { n: number }"]);
  expect(rowOf(block(blocks, "rule:neverJumps"), "Depends on")).toEqual(["Step"]);
  expect(rowOf(block(blocks, "rule:reachesTwo"), "Eventually")).toEqual(["n === 2"]);
  expect(rowOf(block(blocks, "rule:returnsToZero"), "Again and again")).toEqual(["n === 0"]);
  expect(rowOf(block(blocks, "rule:returnsToZero"), "Depends on")).toEqual(["Step"]);
});
