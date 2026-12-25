import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { selectEvictions } from "../src/domain/assets.ts";

const choices = [0, 1, 3];
const lists = [[]];
for (const sizes of lists) {
  if (sizes.length < 3) for (const size of choices) lists.push([...sizes, size]);
}

const cases = [];
for (const sizes of lists) {
  for (let incoming = 0; incoming <= 3; incoming++) {
    for (let budget = 0; budget <= 14; budget++) cases.push({ sizes, incoming, budget });
  }
}

const protectedAsset = { name: "Keep", bytes: 2, accessedMs: 0 };
const inputs = cases.map(({ sizes, incoming, budget }) => [
  sizes,
  [sizes.reduce((held, size) => held + size, incoming + protectedAsset.bytes), budget],
]);
const cwd = "scripts/fixtures/lean-demo";
execFileSync("lake", ["--wfail", "build", "Eviction"], { cwd, stdio: "inherit" });
const counts = JSON.parse(
  execFileSync("lake", ["env", "lean", "--run", "../../../test/CheckEviction.lean"], {
    cwd,
    input: JSON.stringify(inputs),
    encoding: "utf8",
  }),
);
assert.equal(counts.length, cases.length);
for (const [i, { sizes, incoming, budget }] of cases.entries()) {
  const candidates = sizes.map((bytes, index) => ({ name: String(index), bytes, accessedMs: index + 1 }));
  const stored = [protectedAsset, ...candidates.toReversed()];
  const actual = selectEvictions(stored, incoming, budget, new Set(["keep"]));
  assert.equal(actual?.length ?? null, counts[i], JSON.stringify(cases[i]));
  const expected = counts[i] === null ? null : candidates.slice(0, counts[i]).map(({ name }) => name);
  assert.deepEqual(actual, expected, JSON.stringify(cases[i]));
}
console.log(`selectEvictions agrees with Lean evictCount on ${cases.length} cases.`);
