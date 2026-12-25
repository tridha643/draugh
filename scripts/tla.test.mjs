import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as tla from "./tla-lib.mjs";
import { buildBatches, lockEntries, lockedPackages, modelKey, readVerdicts, saveVerdicts } from "./tla-lib.mjs";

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
    const lock = (tla, effect) => lockEntries(`  tla@${tla}: {}\n  effect@${effect}: {}\n  '@scope/pkg@${effect}': {}\n`);
    const key = (salt = "s", locked = lock(1, 1)) => modelKey(join(root, "m.tla.ts"), salt, locked);

    const before = key();
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    write("other.ts", "2");
    expect(key()).toBe(before);
    expect(key("t")).not.toBe(before);
    expect(key("s", lock(2, 1))).not.toBe(before);
    expect(key("s", lock(1, 2))).toBe(before);
    for (const name of ["effect", "effect/Effect", "@scope/pkg", "@scope/pkg/sub"]) {
      write("lib/index.ts", `// It's here.\nimport "${name}";`);
      expect(key("s", lock(1, 2))).not.toBe(key());
    }
    write("lib/index.ts", "export const b = 2;");
    expect(key()).not.toBe(before);
    write("a.ts", 'export { b as a } from "./gone";');
    expect(key()).toBeNull();
  });

  it("follows imports with or without a TypeScript extension", () => {
    const root = mkdtempSync(join(tmpdir(), "draugh-tla-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, "m.tla.ts"), 'import "./dep";');
    const key = () => modelKey(join(root, "m.tla.ts"), "s", new Map());
    mkdirSync(join(root, "dep"));
    for (const target of ["dep.ts", "dep.tsx", "dep/index.ts", "dep/index.tsx"]) {
      writeFileSync(join(root, target), "1");
      const before = key();
      expect(before).not.toBeNull();
      writeFileSync(join(root, target), "2");
      expect(key()).not.toBe(before);
      rmSync(join(root, target));
    }
  });

  it("keeps other worktrees' newest verdicts when it saves", () => {
    const root = mkdtempSync(join(tmpdir(), "draugh-tla-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "new", "nested", "tla.json");
    expect(readVerdicts(file)).toEqual(new Set());

    saveVerdicts(file, ["mine", "shared"]);
    saveVerdicts(file, ["shared", "theirs"]);
    expect([...readVerdicts(file)]).toEqual(["mine", "shared", "theirs"]);

    const many = Array.from({ length: 999 }, (_, i) => `k${i}`);
    saveVerdicts(file, many);
    expect([...readVerdicts(file)]).toEqual(["theirs", ...many]);
    expect(readdirSync(join(root, "new", "nested"))).toEqual(["tla.json"]);
  });

  it("checks every model again when the verdicts are damaged or can't be saved", () => {
    const root = mkdtempSync(join(tmpdir(), "draugh-tla-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "tla.json");
    for (const damaged of ["{}", "[\"half"]) {
      writeFileSync(file, damaged);
      expect(readVerdicts(file)).toEqual(new Set());
    }
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    onTestFinished(() => warn.mockRestore());
    saveVerdicts(join(file, "tla.json"), ["mine"]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^The next run checks these models again: E/));
  });

  it("selects the lockfile entries of the named packages and everything they mention", () => {
    const tla = "tla@1.0.0:\n    resolution: {integrity: x}\n";
    const dep = "'@scope/dep@2.0.0':\n    resolution: {integrity: y}\n";
    const tlaLinks = "tla@1.0.0:\n    dependencies:\n      '@scope/dep': 2.0.0(peer@1.0.0)\n      alias: real@4.0.0\n";
    const real = "real@4.0.0(peer@1.0.0): {}\n";
    const tlaImport = "      tla:\n        specifier: ^1\n        version: 1.0.0\n";
    const importer = `.:\n    dependencies:\n${tlaImport}      real:\n        specifier: ^4\n        version: 4.0.0\n`;
    const lock = ["importers:\n", importer, tla, dep, "other@3.0.0: {}\n", tlaLinks, real].join("  ");
    expect(lockedPackages(lockEntries(lock), ["tla", "missing"])).toEqual([tlaImport, dep, real, tla, tlaLinks]);
  });
});

it("names the failing TLA-ts batch and prints its counterexample", async () => {
  const root = mkdtempSync(join(tmpdir(), "draugh-tla-"));
  const model = join(root, "broken.tla.ts");
  const other = join(root, "good.tla.ts");
  writeFileSync(other, "let n = 0;\nexport const step = () => { n = 1; };\nexport const bounded = () => n <= 1;\n");
  writeFileSync(model, "let n = 0;\nexport const step = () => { n = 1; };\nexport const staysZero = () => n === 0;\n");
  vi.spyOn(tla, "buildBatches").mockImplementation((files) => [files]);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const summary = vi.spyOn(console, "error").mockReturnValue();
  vi.spyOn(process, "argv", "get").mockReturnValue(["node", "scripts/tla.mjs", other, model]);
  vi.stubEnv("TLA_CACHE", "");
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw Error(`exit ${code}`);
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  await expect(import("./tla.mjs")).rejects.toThrow("exit 1");
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`--- TLA-ts failed (${other}, ${model}) ---`));
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining("staysZero"));
  expect(summary).toHaveBeenCalledWith(expect.stringContaining("TLA-ts failed in 1 batch(es) (0/2 models passed"));
}, 30_000);
