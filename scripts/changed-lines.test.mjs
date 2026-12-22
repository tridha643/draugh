import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changedLines } from "./changed-lines.mjs";

const repos = [];

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

/** Commits the files of `before` and then of `after` in a scratch repository, and returns the lines `after` changed. */
const linesChanged = (before, after) => {
  const repo = mkdtempSync(join(tmpdir(), "draugh-changed-lines-"));
  repos.push(repo);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
  const commit = (files) => {
    for (const [path, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), lines.map((line) => `${line}\n`).join(""));
    }
    git("add", "-A");
    git("commit", "-qm", "files");
  };
  git("init", "-q");
  commit({ ".fallowrc.json": ['{ "ignorePatterns": ["web/**"] }'], ...before });
  commit(after);
  return changedLines("HEAD~1", repo);
};

const isAdult = ["export function isAdult(person) {", "  return person.ageInYears >= 18;", "}"];
const isRetired = ["export function isRetired(person) {", "  return person.ageInYears >= 67;", "}"];

describe("scripts/changed-lines", () => {
  it("numbers the added lines of every file", () => {
    const after = { "src/a.ts": ["one", "two", "three", "four"], "src/b c.ts": ["five"] };
    expect(linesChanged({ "src/a.ts": ["one", "three"] }, after)).toEqual({ "src/a.ts": [2, 4], "src/b c.ts": [1] });
  });

  it("numbers lines past the ninth and ignores color codes inside the code itself", () => {
    const start = Array.from({ length: 11 }, (_, i) => `line ${i}`);
    const colored = ["print \x1b[1m+++ b/nope", "print \x1b[36m@@ -1 +90 @@", "last"];
    const before = { "src/a.ts": [...start, "print \x1b[32m+"] };
    expect(linesChanged(before, { "src/a.ts": [...start, ...colored] })).toEqual({ "src/a.ts": [12, 13, 14] });
  });

  it("skips code moved verbatim from another file, but keeps the lines changed around it", () => {
    const before = { "src/people.ts": [...isAdult, ...isRetired] };
    const isAdultAt21 = isAdult.map((line) => line.replace("18", "21"));
    const after = { "src/people.ts": [], "src/pension.ts": ["// Pensions", ...isRetired, ...isAdultAt21] };
    const { "src/pension.ts": lines } = linesChanged(before, after);
    expect(lines).toContain(1);
    expect(lines).toContain(6);
    expect(lines).not.toContain(3);
  });

  it("returns nothing for a branch that only moves code, even when it indents it", () => {
    const after = { "src/people.ts": [], "src/adults.ts": isAdult.map((line) => `  ${line}`) };
    expect(linesChanged({ "src/people.ts": isAdult }, after)).toEqual({});
  });

  it("keeps copied code, because the original stays", () => {
    expect(linesChanged({ "src/people.ts": isAdult }, { "src/adults.ts": isAdult })).toEqual({
      "src/adults.ts": [1, 2, 3],
    });
  });

  it("keeps code that moved inside its own file, in line order with the other additions", () => {
    const before = { "src/people.ts": [...isAdult, ...isRetired] };
    const { "src/people.ts": lines } = linesChanged(before, { "src/people.ts": [...isRetired, ...isAdult, "// End"] });
    expect(lines).toHaveLength(4);
    expect(lines.at(-1)).toBe(7);
    expect(lines).toEqual(lines.toSorted((a, b) => a - b));
  });

  it("keeps code that moved out of tests and paths Fallow ignores", () => {
    const before = {
      "web/people.ts": isAdult,
      "test/people.ts": isRetired,
      "src/people.test.ts": ["const shared = makeSharedPerson(1);"],
    };
    const after = {
      "web/people.ts": [],
      "test/people.ts": [],
      "src/people.test.ts": [],
      "src/people.ts": [...isAdult, ...isRetired, "const shared = makeSharedPerson(1);"],
    };
    expect(linesChanged(before, after)).toEqual({ "src/people.ts": [1, 2, 3, 4, 5, 6, 7] });
  });
});
