import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vitest";
import conventionsPlugin from "./index.ts";

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
const { rules } = conventionsPlugin;

it("keeps the name the lint configs refer to", () => {
  expect(conventionsPlugin.meta?.name).toBe("conventions");
});

const reExport = (name: string) => ({ message: new RegExp(`^This file re-exports ${name} from '\\./a'.* import ${name} from the defining file`) });
const oneWord = (name: string) => ({ message: new RegExp(`^Exported \`${name}\` is one word.* Rename it to two or three words`) });
const domainReuse = (name: string, file: string) => ({
  message: new RegExp(`^src/domain/${file} already exports \`${name}\`.* delete it and import that one`),
});
const comment = { message: /^Comments go stale .* in a name, a type or a test\. .*`\/\/ why: <the fact>`\.$/ };

tester.run("no-re-export", rules["no-re-export"], {
  valid: [
    "export const cardTitle = 1; const local = 2; export { local };",
    'import { a } from "./a"; export const total = a;',
    'import { a } from "./a"; export default a + 1;',
    'export type CardKind = "md";',
  ],
  invalid: [
    { code: 'export * from "./a";', errors: [reExport("everything")] },
    { code: 'export { b, type C, "d e" as f } from "./a";', errors: [reExport("b"), reExport("C"), reExport('"d e"')] },
    { code: 'import { b } from "./a"; export { b };', errors: [reExport("b")] },
    { code: 'import type { B } from "./a"; export type { B };', errors: [reExport("B")] },
    { code: 'import b from "./a"; export default b;', errors: [reExport("b")] },
  ],
});

tester.run("searchable-export-name", rules["searchable-export-name"], {
  valid: [
    "export function commitHistory() {}",
    "export const cardTitle = 1, LIMIT = 2;",
    "export const Desk = () => null;",
    "export type palette = string;",
    "type palette = string; export type { palette };",
    "const cardTitle = 1; export { cardTitle as default };",
    "function commit() { const batch = 1; }",
  ],
  invalid: [
    { code: "export function commit() {}", errors: [oneWord("commit")] },
    { code: "export const batches = [], defaults = 1;", errors: [oneWord("batches"), oneWord("defaults")] },
    { code: "const auth = 1; export { auth };", errors: [oneWord("auth")] },
  ],
});

tester.run("no-domain-name-reuse", rules["no-domain-name-reuse"], {
  valid: [
    'import { PALETTES } from "../../src/domain/board-values";',
    "function draw() { const PALETTES = []; return PALETTES; }",
    "const cardTitle = 1;",
  ],
  invalid: [
    { code: 'const PALETTES = ["light"];', errors: [domainReuse("PALETTES", "board-values.ts")] },
    { code: "export const shapeBounds = 1;", errors: [domainReuse("shapeBounds", "canvas.ts")] },
    { code: "export function waypointBounds() {}", errors: [domainReuse("waypointBounds", "spline.ts")] },
    { code: "function shapeBounds() {}", errors: [domainReuse("shapeBounds", "canvas.ts")] },
  ],
});

tester.run("no-comments", rules["no-comments"], {
  valid: [
    "// why: Safari drops clipboard permission once the click is spent.\nconst a = 1;",
    "// @vitest-environment node\nconst a = 1;",
    '/// <reference types="vite/client" />\nconst a = 1;',
    '///<reference types="vite/client" />\nconst a = 1;',
    "/** @jsxImportSource react */\nconst a = 1;",
    "const a = /*@__PURE__*/ make();",
    "// @ts-expect-error the fixture is malformed\nconst a = 1;",
    "/** @public */\nexport const cardTitle = 1;",
    "// oxlint-disable-next-line no-console\nconst a = 1;",
    "const a = /* @__PURE__ */ make();",
    "/*! Copyright 2026 Example\n * MIT */\nconst a = 1;",
    "#!/usr/bin/env node\nconst a = 1;",
    "/** @strongFair */\nexport const retry = () => {};",
    "/** @leadsTo isAnswered */\nexport const isSent = () => true;",
    'const a = "// text", b = `/* css */`;',
  ],
  invalid: [
    { code: "// Adds one.\nconst a = 1;", errors: [comment] },
    { code: "const a = 1; // one", errors: [comment] },
    { code: "/** The card's title. */\nconst a = 1;", errors: [comment] },
    { code: "/**\n * The card's title.\n * @public\n */\nconst a = 1;", errors: [comment] },
    { code: "/** @public\n * The card's title.\n */\nconst a = 1;", errors: [comment] },
    { code: "/* why: blocks can grow */\nconst a = 1;", errors: [comment] },
    { code: "// why:\nconst a = 1;", errors: [comment] },
    { code: "// This is why: it broke.\nconst a = 1;", errors: [comment] },
    { code: "// Callers of the @public API.\nconst a = 1;", errors: [comment] },
    { code: "// Like /<reference but not one.\nconst a = 1;", errors: [comment] },
    { code: "/** Runs again. @fair */\nexport const retry = () => {};", errors: [comment] },
    { code: "/** @fair It runs again. */\nexport const retry = () => {};", errors: [comment] },
    { code: "/** @leadsTo */\nexport const isSent = () => true;", errors: [comment] },
    { code: "//* @fair \nexport const retry = () => {};", errors: [comment] },
    { code: "/* Runs again.* @fair */\nexport const retry = () => {};", errors: [comment] },
    { code: "// Keep this!\nconst a = 1;", errors: [comment] },
    { code: "// why: the first line is fine,\n// but it may not continue.\nconst a = 1;", errors: [comment] },
    { code: "try { a(); } catch { /* ignored */ }", errors: [comment] },
    { code: "const a = <p>{/* why: hidden */}</p>;", languageOptions: { parserOptions: { lang: "tsx" } }, errors: [comment] },
  ],
});
