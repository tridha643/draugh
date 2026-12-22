import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { buildBatches, modelKey } from "./tla-lib.mjs";

describe("scripts/tla", () => {
  it("keeps heavy models solo and batches the remaining models", () => {
    const files = Array.from({ length: 17 }, (_, i) => `models/m-${i}.tla.ts`);
    const batches = buildBatches(files, 4);
    expect(batches).toEqual([
      ["models/m-0.tla.ts"],
      ["models/m-1.tla.ts"],
      ["models/m-2.tla.ts"],
      ["models/m-3.tla.ts"],
      ["models/m-4.tla.ts"],
      ["models/m-5.tla.ts"],
      ["models/m-6.tla.ts"],
      ["models/m-7.tla.ts"],
      ["models/m-8.tla.ts", "models/m-9.tla.ts", "models/m-10.tla.ts", "models/m-11.tla.ts"],
      ["models/m-12.tla.ts", "models/m-13.tla.ts", "models/m-14.tla.ts", "models/m-15.tla.ts"],
      ["models/m-16.tla.ts"],
    ]);
  });

  it("caps solo count to the number of files when few models exist", () => {
    expect(buildBatches(["a.tla.ts", "b.tla.ts"], 4)).toEqual([["a.tla.ts"], ["b.tla.ts"]]);
    expect(buildBatches(Array.from({ length: 12 }, (_, i) => `m-${i}`), 6)).toHaveLength(12);
  });

  it("changes a model's key only when something it can reach changes", () => {
    const root = mkdtempSync(join(tmpdir(), "draugh-tla-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const write = (path, source) => writeFileSync(join(root, path), source);
    mkdirSync(join(root, "lib"));
    write("m.tla.ts", 'import { a } from "./a.ts";');
    write("a.ts", 'export { b as a } from "./lib";');
    write("lib/index.ts", 'export const b = () => import("../m.tla.ts");');
    write("other.ts", "1");
    const key = (salt = "s") => modelKey(join(root, "m.tla.ts"), salt);

    const before = key();
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    write("other.ts", "2");
    expect(key()).toBe(before);
    expect(key("t")).not.toBe(before);
    write("lib/index.ts", "export const b = 2;");
    expect(key()).not.toBe(before);
    write("a.ts", 'export { b as a } from "./gone";');
    expect(key()).toBeNull();
  });
});
