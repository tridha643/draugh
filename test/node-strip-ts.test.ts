import { globSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** Every module `node src/main.ts` can load; vitest's esbuild transform accepts syntax Node's strip-only mode rejects. */
const PRODUCT_MODULES = globSync("src/**/*.ts", { cwd: ROOT }).filter((path) => !path.endsWith(".test.ts"));

const strip = (source: string): string => stripTypeScriptTypes(source, { mode: "strip" });

describe("Node strip-only TypeScript", () => {
  it("rejects syntax that needs a transform: parameter properties, enums, and namespaces", () => {
    expect(() => strip("class A { constructor(readonly x: number) {} }")).toThrow(/parameter property/);
    expect(() => strip("enum E { A }")).toThrow(/enum/);
    expect(() => strip("namespace N { export const x = 1; }")).toThrow(/namespace/);
  });

  it("finds the product modules", () => {
    expect(PRODUCT_MODULES).toContain(join("src", "main.ts"));
  });

  it.each(PRODUCT_MODULES)("strips %s", (path) => {
    expect(() => strip(readFileSync(join(ROOT, path), "utf8"))).not.toThrow();
  });
});
