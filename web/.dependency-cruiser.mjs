import { getAvailableTranspilers } from "dependency-cruiser";

// Without a TypeScript compiler, dependency-cruiser skips every .ts and .tsx file, warns and still exits 0.
if (!getAvailableTranspilers().some((t) => t.name === "typescript" && t.available)) {
  throw new Error("dependency-cruiser found no TypeScript compiler it supports, so it would check nothing");
}

const TESTS = "\\.test\\.ts$|^src/testCanvas\\.ts$";

/** Import rules for the web app. Fallow owns the backend's zones in `.fallowrc.json`. */
export default {
  forbidden: [
    {
      name: "no-cycles",
      comment: "Modules in a cycle can read each other before they initialize. Type-only cycles count too.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-unresolvable",
      comment: "Every import must resolve from web's own files and dependencies.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-tests-in-app",
      comment: "App code must not import tests or test helpers.",
      severity: "error",
      from: { pathNot: TESTS },
      to: { path: TESTS },
    },
    {
      name: "no-dev-dependencies-in-app",
      comment: "Packages the browser loads belong in dependencies.",
      severity: "error",
      from: { path: "^src/", pathNot: TESTS },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "backend-domain-only",
      comment: "The web app shares src/domain with the server. The rest of the backend needs Node and Postgres.",
      severity: "error",
      from: { path: "^src/" },
      to: { path: "^\\.\\./", pathNot: "^\\.\\./src/domain/" },
    },
    {
      name: "domain-files-browser-safe",
      comment:
        "Web code reached a domain file that needs effect, node: or another package, which must stay out of the browser bundle. Move the shared value or type into a dependency-free file such as src/domain/board-values.ts and import it from there on both sides. Do not copy it into web/src.",
      severity: "error",
      from: { path: "^\\.\\./src/domain/" },
      to: { pathNot: "^\\.\\./src/domain/" },
    },
    {
      name: "engine-without-ui",
      comment: "models/ runs the engine in Node, so it must not import React components or app state.",
      severity: "error",
      from: { path: "^src/engine/", pathNot: TESTS },
      to: { path: "^src/", pathNot: "^src/(engine/|host\\.ts$|types\\.ts$)" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    // Without these, packages that only declare "exports" look unresolvable.
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default", "types"] },
  },
};
