import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { blocksInCard } from "./review-blocks.mjs";
import { extractCard } from "./lean-card.mjs";

const FIXTURE = "scripts/fixtures/lean-demo";
const eviction = readFileSync(join(FIXTURE, "eviction.jsonl"), "utf8");
const trust = readFileSync(join(FIXTURE, "trust.jsonl"), "utf8");
const blockOf = (card, name) => blocksInCard(card).find((block) => block.id === `lean:${name}`);
const rowOf = (block, label) => block.rows.find((row) => row.label === label)?.values;
const changed = (card) =>
  Array.from(card.matchAll(/class="block [^"]*changed" data-draugh-target="([^"]+)"/g), (m) => m[1]);

const folders = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true })));

test("shows the proven eviction rule, theorems before definitions", () => {
  const card = extractCard(eviction, { source: FIXTURE });
  expect(card).toContain('<h2 class="">All 4 theorems are proven</h2>');
  expect(card).toContain("Lean checked the proofs. A person must still check");
  expect(blocksInCard(card).map((block) => [block.id, block.status])).toEqual([
    ["lean:freedBytes_succ", "Proven"],
    ["lean:evictCount_fits", "Proven"],
    ["lean:evictCount_fewest", "Proven"],
    ["lean:evictCount_refuses", "Proven"],
    ["lean:freedBytes", undefined],
    ["lean:evictCount", undefined],
  ]);
  const fewest = blockOf(card, "evictCount_fewest");
  expect(fewest.title).toBe("Evict count fewest");
  expect(rowOf(fewest, "Promises")).toEqual([
    "∀ (fewer : Nat), fewer < count → budget < held - freedBytes sizes fewer",
  ]);
  expect(rowOf(fewest, "Relies on")).toEqual(["evictCount", "freedBytes", "freedBytes_succ"]);
  expect(rowOf(blockOf(card, "evictCount"), "Body")[0]).toContain("if held ≤ budget then some 0");
});

test("highlights only the theorem whose promise changed in the next round", () => {
  const first = extractCard(eviction, { source: FIXTURE });
  const edited = eviction.replace("fewer < count → budget <", "fewer ≤ count → budget <");
  expect(edited).not.toBe(eviction);
  const second = extractCard(edited, { source: FIXTURE, earlier: blocksInCard(first) });
  expect(changed(second)).toEqual(["lean:evictCount_fewest"]);
  expect(second).toContain('<s class="code">∀ (fewer : Nat), fewer &lt; count');
  expect(changed(extractCard(eviction, { source: FIXTURE, earlier: blocksInCard(first) }))).toEqual([]);
});

test("spreads sorry to theorems that use an unfinished one, naming the source", () => {
  const card = extractCard(trust, { source: FIXTURE });
  expect(card).toContain('<h2 class="bad">1 of 5 theorems are proven, 2 unfinished, 2 rest on assumptions');
  for (const name of ["double_le", "quad_le"])
    expect(blockOf(card, name)).toMatchObject({ status: "Unfinished", tone: "bad" });
  expect(rowOf(blockOf(card, "double_le"), "Unfinished")).toEqual(["This proof uses sorry"]);
  expect(rowOf(blockOf(card, "quad_le"), "Unfinished in")).toEqual(["double_le"]);
  expect(blockOf(card, "double_le").title).toBe("Double at most");
  expect(blockOf(card, "half_lt")).toMatchObject({ status: "Proven", tone: "good" });
  expect(rowOf(blockOf(card, "middle"), "Takes")).toEqual(["n : Nat", "h : 0 < n"]);
});

test("warns on custom axioms and compiler escapes, and lists who uses them", () => {
  const card = extractCard(trust, { source: FIXTURE });
  expect(blockOf(card, "tick_later")).toMatchObject({ status: "Rests on assumptions", tone: "warn" });
  expect(rowOf(blockOf(card, "tick_later"), "Assumes")).toEqual(["clock_monotone"]);
  expect(rowOf(blockOf(card, "quickHash_stable"), "Assumes")).toEqual(["quickHash"]);
  expect(blockOf(card, "clock_monotone")).toMatchObject({ kind: "Axiom", status: "Trusted, not proven" });
  expect(rowOf(blockOf(card, "clock_monotone"), "Used by")).toEqual(["tick_later"]);
  expect(rowOf(blockOf(card, "fastHash"), "Used by")).toEqual(["Nothing yet"]);
  expect(rowOf(blockOf(card, "quickHash"), "Runs instead")).toEqual(["slowHash"]);
  expect(blockOf(card, "slowHash").kind).toBe("Definition");
});

test("warns on an axiom from another package, but not on Lean's own", () => {
  const edited = trust
    .split("\n")
    .map((line) =>
      line.includes('"name":"half_lt"') ? line.replace('["propext"]', '["Classical.choice","Other.clock"]') : line,
    )
    .join("\n");
  const block = blockOf(extractCard(edited, { source: FIXTURE }), "half_lt");
  expect(block).toMatchObject({ status: "Rests on assumptions", tone: "warn" });
  expect(rowOf(block, "Assumes")).toEqual(["Other.clock"]);
});

test("never shows proven when the kernel recheck is missing", () => {
  const card = extractCard(eviction.replace(/\{"kernelChecked":\d+\}/, ""), { source: FIXTURE });
  expect(card).not.toContain("Proven");
  expect(card).toContain('<h2 class="warn">0 of 4 theorems are proven</h2>');
  expect(blockOf(card, "evictCount_fits")).toMatchObject({ status: "Not rechecked", tone: "warn" });
  expect(card).toContain("Lean's kernel did not recheck");
});

test("says when a project proves nothing, and leaves out the colors it doesn't use", () => {
  const definitions = eviction.split("\n").filter((line) => !line.includes('"kind":"theorem"'));
  const card = extractCard(definitions.join("\n"), { source: FIXTURE });
  expect(card).toContain('<h2 class="warn">No theorems to review</h2>');
  expect(card).toContain("Square boxes are theorems.</p>");
});

test("keeps Lean text as text", () => {
  const card = extractCard(trust, { source: '<b>"x"</b>' });
  expect(card).not.toMatch(/<img|<b>"x"/);
  expect(card.match(/<\/script>/g)).toHaveLength(1);
  expect(card).toContain("&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;");
  expect(rowOf(blockOf(card, "double_le"), "About")[0]).toContain("</script><img");
});

const lakeBin = [process.env.PATH, join(homedir(), ".elan", "bin")].join(delimiter);
const hasLake = !spawnSync("lake", ["--version"], { env: { ...process.env, PATH: lakeBin } }).error;
const runCard = (args) =>
  spawnSync(process.execPath, ["scripts/lean-card.mjs", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: lakeBin },
  });

test.skipIf(!hasLake)(
  "builds and extracts the real project, and fails with Lean's message once the proof breaks",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "lean-card-"));
    folders.push(dir);
    cpSync(FIXTURE, dir, { recursive: true, filter: (path) => !path.includes(".lake") });
    const run = runCard([dir]);
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(extractCard(eviction, { source: dir }));
    const source = join(dir, "Eviction.lean");
    writeFileSync(source, readFileSync(source, "utf8").replace("if held ≤ budget", "if held < budget"));
    const broken = runCard([dir]);
    expect(broken.status).toBe(1);
    expect(broken.stdout).toBe("");
    expect(broken.stderr).toContain("Lean could not build");
    expect(broken.stderr).toMatch(/Eviction\.lean:\d+:\d+: .*\n/);
  },
  180_000,
);
