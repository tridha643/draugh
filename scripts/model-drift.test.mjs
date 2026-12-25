import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { codeHash, DRIFT_ADVICE, driftedCopies, readCopies, unlinkedModels } from "./model-drift.mjs";

const folders = [];
const fileOf = (source, name = "code.ts") => {
  const folder = mkdtempSync(join(tmpdir(), "drift-"));
  folders.push(folder);
  writeFileSync(join(folder, name), source);
  return join(folder, name);
};
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true })));

it("finds every model compared with the code it copies as that code is now", () => {
  expect(driftedCopies(readCopies()), DRIFT_ADVICE).toEqual([]);
});

it("makes every model import the code it checks or name the code it copies", () => {
  expect(unlinkedModels(readCopies())).toEqual([]);
});

it("links each Lean proof to production code, excluding intentional trust violations", () => {
  const proofs = globSync(
    ["src/**/*.lean", "web/src/**/*.lean", "models/**/*.lean", "scripts/fixtures/lean-demo/**/*.lean"],
    {
      exclude: ["scripts/fixtures/lean-demo/Trust/Escapes.lean"],
    },
  );
  const copies = Object.values(readCopies());
  for (const proof of proofs) {
    const linked = copies.some(
      (refs) => refs[proof] && Object.keys(refs).some((ref) => /^(web\/)?src\/.+\.tsx?(#|$)/.test(ref)),
    );
    expect(linked, `Link ${proof} to the implementation in models/copies.json and run it in CI.`).toBe(true);
  }
});

it("ignores comments, formatting and the code around a declaration", () => {
  const before = fileOf("class Box { #save(a) { if (a) return; send(a); } }");
  const after = fileOf(
    "const other = 1;\nclass Box {\n  // sends\n  #save(a) {\n    if (a) return;\n    send(a);\n  }\n}",
  );
  expect(codeHash(`${after}#save`)).toBe(codeHash(`${before}#save`));
});

it("notices a change inside quoted text", () => {
  expect(codeHash(`${fileOf('const say = "a  b";')}#say`)).not.toBe(codeHash(`${fileOf('const say = "a b";')}#say`));
});

it("reports code that changed and code that is gone", () => {
  const path = fileOf("const store = { save: (a) => send(a), load: () => read() };");
  const copies = { box: { [`${path}#save`]: codeHash(`${path}#save`), [`${path}#load`]: codeHash(`${path}#load`) } };
  expect(driftedCopies(copies)).toEqual([]);
  writeFileSync(path, "const store = { save: (a) => a && send(a) };");
  expect(driftedCopies(copies)).toEqual([`box: ${path}#save changed`, `box: ${path}#load no longer exists`]);
});

it("compares a file without named code as a whole", () => {
  const path = fileOf("ln -s a b\n", "install.sh");
  expect(codeHash(path)).not.toBeNull();
  expect(codeHash(`${path}#link`)).toBeNull();
  expect(codeHash(join(path, "gone.sh"))).toBeNull();
});

it("finds named code of every shape, wherever it is nested", () => {
  const code = `function run() { return 1; }
class Box { size = 1; static open() { return 2; } #shut = 3; bare; }
interface Lid { wide: true }
const { size } = run();
const run2 = { run: () => { const inner = 4; } };
type Alias = 1;`;
  const path = fileOf(code);
  const hashOf = (name) => codeHash(`${path}#${name}`);
  for (const name of ["run", "Box", "size", "open", "shut", "Lid", "run2", "inner"])
    expect(hashOf(name), name).toMatch(/^[0-9a-f]{12}$/);
  for (const name of ["bare", "wide", "Alias", "missing"]) expect(hashOf(name), name).toBeNull();
  const second = fileOf(code.replace("inner = 4", "inner = 5"));
  expect(codeHash(`${second}#run`)).not.toBe(hashOf("run"));
  expect(codeHash(`${second}#Box`)).toBe(hashOf("Box"));
});

it("compares whole code files by their tokens, and other files by their text", () => {
  for (const name of ["a.ts", "a.tsx", "a.mjs", "a.cts", "a.js"]) {
    const spaced = fileOf("/** Says hi. */\nconst a  = 1;", name);
    expect(codeHash(spaced), name).toBe(codeHash(fileOf("const a = 1;", name)));
    expect(codeHash(spaced), name).not.toBe(codeHash(fileOf("const a = 2;", name)));
  }
  for (const name of ["a.ts.txt", "a.tsv", "ats", "a.css"])
    expect(codeHash(fileOf("a  b", name)), name).not.toBe(codeHash(fileOf("a b", name)));
  expect(codeHash(fileOf("a\n", "a.sh"))).toBe("87428fc52280");
  expect(codeHash(fileOf("const a = 1;"))).toBe("b18e02664ee8");
});

it("keeps every token of the code", () => {
  const hashes = ["f(a, b)", "f(a b)", "f(ab)", "f(a, b", "f(/** x */ a, b)"].map((text) => codeHash(fileOf(text)));
  expect(new Set(hashes).size).toBe(4);
  expect(hashes[4]).toBe(hashes[0]);
});

it("lists only models that neither import code nor name it", () => {
  const home = process.cwd();
  const folder = mkdtempSync(join(tmpdir(), "drift-"));
  folders.push(folder);
  mkdirSync(join(folder, "models"));
  const model = (name, text) => writeFileSync(join(folder, "models", name), text);
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src/a.ts"), "export const a = 1;");
  model("linked.tla.ts", "import { a } from '../src/a.ts';");
  model("default.tla.ts", 'import x from "../src/a.ts";');
  model("comment.tla.ts", '// from "../src/a.ts"');
  model("types.tla.ts", 'import type { A } from "../src/a.ts";');
  model("inline.tla.ts", 'import { type A } from "../src/a.ts";');
  model("side.tla.ts", 'import "../src/a.ts";');
  model("missing.tla.ts", 'import { a } from "../src/missing.ts";');
  model("empty.tla.ts", "let a = 1;");
  model("self.tla.ts", "let a = 1;");
  model("oneway.tla.ts", "let a = 1;");
  model("a.ts", "export const a = 1;");
  model("local.tla.ts", 'import { a } from "./a.ts";');
  model("named.tla.ts", "let a = 1;");
  model("readme.ts", "let a = 1;");
  mkdirSync(join(folder, "models/react"));
  model("react/Timer.tla", '(* Example client code\nimport { a } from "../../src/a.ts";\n*)');
  mkdirSync(join(folder, "scripts/fixtures/lean-demo"), { recursive: true });
  writeFileSync(join(folder, "scripts/fixtures/lean-demo/Eviction.lean"), "def count := 1");
  process.chdir(folder);
  try {
    const copies = {
      named: { "models/named.tla.ts": "hash", "src/a.ts#a": "hash" },
      empty: {},
      self: { "models/self.tla.ts": "hash" },
      oneway: { "src/a.ts#a": "hash" },
    };
    expect(unlinkedModels(copies).sort()).toEqual([
      "comment",
      "empty",
      "inline",
      "lean/Eviction",
      "local",
      "missing",
      "oneway",
      "react/Timer",
      "self",
      "side",
      "types",
    ]);
  } finally {
    process.chdir(home);
  }
});
