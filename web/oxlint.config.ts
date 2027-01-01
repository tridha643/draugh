export default {
  categories: { correctness: "error" },
  jsPlugins: [
    { name: "conventions", specifier: "../tools/oxlint/conventions/index.ts" },
    { name: "anti-slop", specifier: "../tools/oxlint/anti-slop/index.ts" },
    { name: "landmines", specifier: "@interfere/landmines" },
  ],
  rules: {
    "anti-slop/no-module-mocking": "error",
    "conventions/no-comments": "error",
    "conventions/no-domain-name-reuse": "error",
    "conventions/no-re-export": "error",
    "conventions/searchable-export-name": "error",
    "landmines/no-fixed-sleep": "error",
    "landmines/no-flake-masking": "error",
    "landmines/no-unsignaled-poll": "error",
    "landmines/strict-msw": "error",
  },
  overrides: [
    {
      // The published entry point has to export what hosts use.
      files: ["src/embed.tsx"],
      rules: { "conventions/no-re-export": "off" },
    },
  ],
};
