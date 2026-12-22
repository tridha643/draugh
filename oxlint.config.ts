import gdp from "@gdp-ts/core/lint/oxlint";

const preset = gdp({
  strict: true,
  allowAssertions: ["src/**/*.test.ts", "test/**"],
});

const testOnly =
  "Test-only: product code under src/ must not import vitest. Shared test helpers live under test/, so `fallow mutation` scores only product code.";

const noVitest = { regex: "^vitest(/|$)", message: testOnly };

const postgresClient = {
  name: "postgres",
  message:
    "Only src/adapters/kyber talks to Postgres. Add the query there behind a method on a port in src/ports, then call the port.",
};

const processEnv = {
  object: "process",
  property: "env",
  message:
    "Only src/main.ts reads the environment. Decode the variable in src/domain/env.ts, then pass the value in as an option from src/main.ts.",
};

const shapeless =
  "Shapeless: says 'some object' while telling readers nothing. Name the domain type, or take `unknown` and decode where you read it.";

export default {
  jsPlugins: [
    ...preset.jsPlugins,
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "conventions", specifier: "./tools/oxlint/conventions/index.ts" },
    { name: "landmines-testing", specifier: "@interfere/landmines/testing" },
  ],
  rules: {
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-widen-then-assert": "error",
    "conventions/no-comments": "error",
    "conventions/no-re-export": "error",
    "conventions/searchable-export-name": "error",
    "typescript/no-restricted-types": ["error", { types: { "{}": shapeless, object: shapeless, Object: shapeless } }],
    "landmines-testing/no-fixed-sleep": "error",
    "landmines-testing/no-flake-masking": "error",
    "landmines-testing/no-test-doubles": "error",
    "landmines-testing/no-unsignaled-poll": "error",
    "landmines-testing/strict-msw": "error",
  },
  overrides: [
    ...preset.overrides,
    {
      files: ["src/**/*.ts"],
      rules: {
        "no-restricted-imports": ["error", { paths: [postgresClient], patterns: [noVitest] }],
        "no-restricted-properties": ["error", processEnv],
      },
    },
    {
      files: ["src/adapters/kyber/**"],
      rules: { "no-restricted-imports": ["error", { patterns: [noVitest] }] },
    },
    {
      files: ["src/main.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          { paths: [{ ...postgresClient, allowTypeImports: true }], patterns: [noVitest] },
        ],
        "no-restricted-properties": "off",
      },
    },
    {
      files: ["src/**/*.test.ts", "test/**"],
      rules: {
        "anti-slop/no-known-value-widening": "off",
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-unknown-returns": "off",
        "typescript/no-restricted-types": "off",
        "no-restricted-imports": "off",
        "no-restricted-properties": "off",
      },
    },
    {
      files: ["test/**"],
      rules: { "conventions/searchable-export-name": "off" },
    },
    {
      files: ["models/**"],
      rules: {
        "anti-slop/no-known-value-widening": "off",
        "conventions/searchable-export-name": "off",
        "gdp-ts/no-type-assertion": "off",
        "no-unassigned-vars": "off",
        "no-unused-vars": "off",
      },
    },
  ],
};
