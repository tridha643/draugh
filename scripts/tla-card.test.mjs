import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { blocksInCard } from "./review-blocks.mjs";
import { modelCard, valueChanges } from "./tla-card.mjs";

const fileOf = (source, name = "example") => {
  const folder = mkdtempSync(join(tmpdir(), "tla-card-"));
  const file = join(folder, `${name}.tla.ts`);
  writeFileSync(file, source);
  return { folder, file };
};
const withCard = async (source, fn, name = "example") => {
  const { folder, file } = fileOf(source, name);
  try {
    return await fn(file, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};
const cardOf = (source) => withCard(source, (file) => modelCard(file));
const checkerTest = (name, run) => test.concurrent(name, run, 30_000);
const targets = (card) => Array.from(card.matchAll(/data-draugh-target="([^"]+)"/g), ([, target]) => target);
const actions = (card) => Array.from(card.matchAll(/<li [^>]*><code>(\w+)/g), ([, action]) => action);
const sections = (card) =>
  new Map(
    Array.from(card.matchAll(/<section[^]*?data-draugh-target="([^"]+)"[^]*?<\/section>/g), ([html, id]) => [id, html]),
  );
const heading = (title, status) => `<strong>${title}</strong><span><i>Rule</i><b>${status}</b>`;
const undoFix = (fixed) => fixed.replace(/const ids = \{ m1: pick\.m1.*\};/, "const ids = pick;");

checkerTest("replays the bug where two tabs hand over the same mark", async () => {
  const fixed = readFileSync("models/review-receipts.tla.ts", "utf8");
  const buggy = undoFix(fixed);
  expect(buggy).not.toBe(fixed);
  await withCard(buggy, async (file) => {
    const card = await modelCard(file);
    expect(card).toContain(heading("Each mark is handed over once", "Broken"));
    expect(card).toContain(heading("Receipts match handovers", "Not checked past this bug"));
    expect(card).toContain("Broken: each mark is handed over once, after 4 steps</h2>");
    expect(card.indexOf("How it breaks")).toBeLessThan(card.indexOf("Every step"));
    for (const text of ["Tab left", "Tab right", "4. Submit marks", "handovers.m1: 1 → 2"]) expect(card).toContain(text);
    const order = ["rule:eachMarkIsHandedOverOnce", "step:0", "step:4", "end", "state", "action:submitMarks"];
    const at = order.map((id) => card.indexOf(`data-draugh-target="tla:example:${id}"`));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    expect(actions(card)).toEqual(["Start", "pickMarks", "pickMarks", "submitMarks", "submitMarks"]);
    const lastStep = card.slice(card.indexOf('data-draugh-target="tla:example:step:4"'), card.indexOf("</ol>"));
    expect(lastStep).toContain("<dt>handovers.m1</dt> <dd><s>1</s> → <b>2</b></dd>");
    expect(await modelCard(file)).toBe(card);
  });
});

checkerTest("reports a passing model with what it leaves out", async () => {
  const card = await modelCard("models/review-receipts.tla.ts");
  expect(card).toContain("<h2>Both rules hold</h2>");
  expect(card).toContain("185 states found · up to 9 steps deep");
  expect(card).toContain("This checks the model, not the code. The model leaves out: cover messages");
  expect(card).not.toContain("Not checked past this bug");
  const [drawn, outside] = [true, false].map((inDiagram) =>
    targets(card).filter((id) => /:(?:states|map):/.test(id) === inDiagram),
  );
  expect(outside).toEqual(
    [
      "about",
      "scope",
      "copies",
      "states",
      "map",
      "rule:eachMarkIsHandedOverOnce",
      "rule:receiptsMatchHandovers",
      "state",
      "action:drawMark",
      "action:pickMarks",
      "action:submitMarks",
      "definitions",
    ].map((id) => `tla:review-receipts:${id}`),
  );
  expect(drawn).toContain("tla:review-receipts:states:handovers.m1: 0, picked.left.m1: true");
  expect(drawn).toContain("tla:review-receipts:map:action:submitMarks");
  expect(new Set(drawn).size).toBe(drawn.length);
  expect(card).toContain(heading("Each mark is handed over once", "Holds"));
});

checkerTest("explains a rule that never comes true", async () => {
  const stuck = await cardOf(
    'let door = "shut";\nexport const knock = () => { door = "knocked"; };\n\n/** @eventually */\nexport const opens = () => door === "open";\n',
  );
  expect(stuck).toContain(heading("Opens", "Broken"));
  expect(stuck).toContain("The model can stay like this forever");
});

checkerTest("names the rule that must follow, not the condition that starts it", async () => {
  const card = await cardOf(
    'let mail = "none";\nexport const send = () => { mail = "sent"; };\n\n/** @leadsTo mailIsRead */\nexport const mailIsSent = () => mail === "sent";\n\nfunction mailIsRead() {\n  return mail === "read";\n}\n',
  );
  expect(card).toContain(heading("Mail is read, once mail is sent", "Broken"));
  expect(card).toContain('<dt>Then eventually</dt><dd><span class="code">mail === &quot;read&quot;</span>');
});

checkerTest("shows a rule broken before any step", async () => {
  const card = await cardOf(
    "let x = 5;\nexport const grow = () => { x = 6; };\n\nexport const staysSmall = () => x < 5;\n",
  );
  expect(actions(card)).toEqual(["Start"]);
  expect(card).toContain("<dt>x</dt> <dd><b>5</b></dd>");
  expect(card).not.toContain("NaN");
});

checkerTest("reviews a fix in two rounds, marking only what changed", async () => {
  const fixed = readFileSync("models/review-receipts.tla.ts", "utf8");
  await withCard(
    undoFix(fixed),
    async (file, folder) => {
      const before = await modelCard(file);
      const roundOne = join(folder, "round-one.html");
      writeFileSync(roundOne, before);
      const cli = spawnSync(
        process.execPath,
        ["scripts/tla-card.mjs", "models/review-receipts.tla.ts", "--since", roundOne],
        {
          encoding: "utf8",
        },
      );
      expect(cli.stderr).toBe("");
      const after = sections(cli.stdout);
      const changed = [...after].filter(([, html]) => /<em>(?:Changed|New)<\/em>/.test(html)).map(([id]) => id);
      expect(changed).toEqual(["tla:review-receipts:action:submitMarks"]);
      expect(after.get("tla:review-receipts:rule:eachMarkIsHandedOverOnce")).toContain("<b>Broken → Holds</b>");
      expect(after.get("tla:review-receipts:rule:receiptsMatchHandovers")).toContain(
        "<b>Not checked past this bug → Holds</b>",
      );
      expect(after.get("tla:review-receipts:action:submitMarks")).toContain('<s class="code">const ids = pick</s>');
      expect(cli.stdout).not.toContain("How it breaks");
      expect(cli.stdout).not.toContain("Removed since the last review");
    },
    "review-receipts",
  );
});

checkerTest("keeps model text as text", async () => {
  const card = await cardOf(
    '// </script><img src=x onerror=alert(1)>\nlet said = "";\nexport const say = (word: "</script>, TRUE") => { said = word; };\n\nexport const quiet = () => said === "";\n',
  );
  expect(card).not.toContain("<img");
  expect(card.match(/<\/script>/g)).toEqual(["</script>"]);
  expect(blocksInCard(card)[2].rows[0].values).toEqual(['word: "</script>, TRUE"']);
  expect(card).toContain("&lt;/script&gt;, TRUE");
});

checkerTest("fails with the checker's message when a model does not compile", async () => {
  await expect(cardOf("let x = ;")).rejects.toThrow("Expression expected");
});

test("lists only the smallest changed parts", () => {
  expect(
    valueChanges("a", "[x |-> [y |-> 1, z |-> <<1, 2>>], w |-> TRUE]", "[x |-> [y |-> 2, z |-> <<1, 2>>], w |-> TRUE]"),
  ).toEqual([{ name: "a.x.y", before: "1", after: "2" }]);
  expect(valueChanges("a", '[x |-> "], y |-> TRUE"]', "[x |-> Null]")).toEqual([
    { name: "a.x", before: '"], y |-> TRUE"', after: "null" },
  ]);
  expect(valueChanges("a", "Null", "[x |-> FALSE]")).toEqual([{ name: "a", before: "null", after: "{ x: false }" }]);
});
