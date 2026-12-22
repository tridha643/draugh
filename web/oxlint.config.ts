export default {
  categories: { correctness: "off" },
  jsPlugins: [{ name: "conventions", specifier: "../tools/oxlint/conventions/index.ts" }],
  rules: {
    "conventions/no-comments": "error",
    "conventions/no-domain-name-reuse": "error",
    "conventions/no-re-export": "error",
    "conventions/searchable-export-name": "error",
  },
  overrides: [
    {
      // The published entry point has to export what hosts use.
      files: ["src/embed.tsx"],
      rules: { "conventions/no-re-export": "off" },
    },
  ],
};
