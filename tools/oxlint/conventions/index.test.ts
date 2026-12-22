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
