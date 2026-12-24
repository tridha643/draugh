import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

it("ignores comments, formatting and the code around a declaration", () => {
  const before = fileOf("class Box { #save(a) { if (a) return; send(a); } }");
  const after = fileOf("const other = 1;\nclass Box {\n  // sends\n  #save(a) {\n    if (a) return;\n    send(a);\n  }\n}");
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
