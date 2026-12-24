import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { extractCard } from "./lean-card.mjs";
import { blocksInCard } from "./review-blocks.mjs";
import { modelBlocks } from "./tla-blocks.mjs";
import { parseVerdict, renderCard } from "./tla-card.mjs";

const FIXTURES = "scripts/fixtures/review-cards";
const fixture = (name) => readFileSync(join(FIXTURES, name), "utf8");
/** Compares a whole card with the one a person last looked at. Rerun with `vitest -u` and view it after a wanted change. */
const expectSaved = (text, name) => expect(text).toMatchFileSnapshot(resolve(FIXTURES, name));

const RULES =
  "inBounds inBlock inSteps inThrow inEmpty fixed guessed everyStep ends returns settlesDown isBusy isLost isPlain elsewhere".split(
    " ",
  );
const outline = (blocks) =>
  blocks
    .map(({ id, kind, title, status = "-", tone = "-", rows }) =>
      [
        `${id} | ${kind} | ${title} | ${status} | ${tone}`,
        ...rows.map(
          (row) =>
            `  ${row.label} (${row.style})${row.values.map((value) => `\n    > ${value.replaceAll("\n", "\n      ")}`).join("")}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");

test("turns every kind of model code into blocks", async () => {
  const blocks = modelBlocks(fixture("every-syntax.txt"), { model: "m", rules: RULES });
  await expectSaved(`${outline(blocks)}\n`, "every-syntax.blocks");
});

const file = "models/tray.tla.ts";
const source = fixture("tray.tla.ts");
const rules = ["sentOnce", "trayFits"];
const text = (value) => new Map(Object.entries(value));
const graph = {
  states: [
    text({ "tray.left": "0", note: '""' }),
    text({ "tray.left": "1", note: '""' }),
    text({ "tray.left": "2", note: '"a <i>"' }),
  ],
  starts: [0],
  steps: [
    [0, 1, "pick"],
    [1, 2, "send"],
  ],
};
const PASSED =
  "@!@!@STARTMSG 2199:0 @!@!@\n28 states generated, 16 distinct states found, 0 states left on queue.\n@!@!@ENDMSG 2199 @!@!@\n@!@!@STARTMSG 2194:0 @!@!@\nThe depth of the complete state graph search is 5.\n@!@!@ENDMSG 2194 @!@!@\n";

test("draws a broken model, then marks what its fix changed", async () => {
  const broken = renderCard({ file, source, rules, verdict: parseVerdict(fixture("tray.checker-output.txt")) });
  await expectSaved(broken, "tray-broken.html.snap");
  const fixed = renderCard({
    file,
    source: source.replace("sent > 2", "sent > 0"),
    rules,
    verdict: parseVerdict(PASSED),
    copies: { "scripts/gone.mjs#tray": "0", "scripts/also-gone.mjs": null },
    graph,
    earlier: blocksInCard(broken),
  });
  await expectSaved(fixed, "tray-fixed.html.snap");
});

const lean = (name, over) =>
  JSON.stringify({
    axioms: [],
    body: null,
    doc: null,
    extern: false,
    given: [],
    implementedBy: null,
    kind: "def",
    module: "Demo",
    name,
    promises: "Nat",
    proofUses: [],
    statementUses: [],
    usesSorry: false,
    ...over,
  });

test("draws every kind of Lean declaration", async () => {
  const trust = readFileSync("scripts/fixtures/lean-demo/trust.jsonl", "utf8");
  const extract = [
    trust.trim(),
    "",
    lean("Queue.Color", { kind: "inductive", promises: "Type" }),
    lean("limit_ge_succ", { kind: "theorem", promises: "1 ≥ 0", statementUses: ["Queue.Color", "Nat.succ"] }),
    lean("runsInC", { extern: true }),
    lean("a_gt_b", { body: Array(12).fill("x").join("\n") }),
    lean("a_eq_b", { body: Array(13).fill("x").join("\n") }),
    lean("a_ne_b", { body: "y".repeat(700) }),
    lean("a_ge_b", { body: "y".repeat(701) }),
    lean("loops", { proofUses: ["loops"] }),
  ].join("\n");
  const card = extractCard(extract, { source: "lean-demo" });
  await expectSaved(card, "lean-trust.html.snap");
});
