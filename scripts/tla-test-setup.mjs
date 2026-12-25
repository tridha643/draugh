import { compile } from "tla";

// why: tla rebuilds its JavaScript model, 8 CPU seconds per test file, when its first compile sees Vitest's globals.
const { getOwnPropertyNames } = Object;
Object.getOwnPropertyNames = (object) =>
  getOwnPropertyNames(object).filter((name) => object !== globalThis || !name.startsWith("__vitest_"));
await compile({ source: "let n = 0;\nexport const step = () => (n = 1);\nexport const small = () => n < 2;\n" });
Object.getOwnPropertyNames = getOwnPropertyNames;
