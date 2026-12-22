import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ALLOWED = /^\/\* (?:why: \S.*|.*\bOFL-1\.1\b.*) \*\/$/;

const bannedComments = (css: string): string[] => (css.match(/\/\*[\s\S]*?\*\//g) ?? []).filter((comment) => !ALLOWED.test(comment));

describe("CSS comments", () => {
  it("allows one-line why comments and font licenses only", () => {
    expect(bannedComments("/* why: iOS zooms */ a{} /* tldraw: OFL-1.1, see x */")).toEqual([]);
    expect(bannedComments("/* header */ a{} /* why: two\n lines */")).toEqual(["/* header */", "/* why: two\n lines */"]);
  });

  it.each(globSync("**/*.css", { cwd: import.meta.dirname }))("%s has no other comments", (file) => {
    expect(bannedComments(readFileSync(join(import.meta.dirname, file), "utf8"))).toEqual([]);
  });
});
