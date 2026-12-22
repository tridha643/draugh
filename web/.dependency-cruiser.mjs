import { getAvailableTranspilers } from "dependency-cruiser";

// Without a TypeScript compiler, dependency-cruiser skips every .ts and .tsx file, warns and still exits 0.
if (!getAvailableTranspilers().some((t) => t.name === "typescript" && t.available)) {
  throw new Error("dependency-cruiser found no TypeScript compiler it supports, so it would check nothing");
}

const TESTS = "\\.test\\.ts$|^src/testCanvas\\.ts$";
const REFERENCES = "\\.reference\\.ts$";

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
      comment:
        "models/ runs the engine in Node, so it must not import React components or app state. Pass the value in as an argument, or move the shared part into src/engine.",
      severity: "error",
      from: { path: "^src/engine/", pathNot: TESTS },
      to: { path: "^src/", pathNot: "^src/(engine/|host\\.ts$|types\\.ts$)" },
    },
    {
      name: "engine-without-react",
      comment:
        "src/engine is plain board logic. Put the hook in src/hooks or the component in src/components, and have it call an engine function that takes and returns plain data. src/hooks/useBoardState.ts is where the engine meets React state, undo and server sync.",
      severity: "error",
      from: { path: "^src/engine/", pathNot: TESTS },
      to: { path: "(^|/)node_modules/(@types/)?react(-dom)?/" },
    },
    {
      name: "primitives-below-hooks",
      comment:
        "Layers run components, hooks, primitives, engine, and each imports only from itself or below. Move the shared part down: plain logic and constants into src/engine, small shared UI into src/primitives.",
      severity: "error",
      from: { path: "^src/primitives/", pathNot: TESTS },
      to: { path: "^src/", pathNot: "^src/(primitives/|engine/|host\\.ts$|types\\.ts$)" },
    },
    {
      name: "hooks-below-components",
      comment:
        "Layers run components, hooks, primitives, engine, and each imports only from itself or below. If the hook needs a component's ref handle, declare that type in src/hooks/canvasHandles.ts. Move shared constants and plain logic into src/engine.",
      severity: "error",
      from: { path: "^src/hooks/", pathNot: TESTS },
      to: { path: "^src/", pathNot: "^src/(hooks/|primitives/|engine/|host\\.ts$|types\\.ts$)" },
    },
    {
      name: "components-below-app",
      comment: "App.tsx and the other files directly in src assemble the layers, so components must not import them. Pass the value in as a prop, or move the shared part into src/hooks or src/engine.",
      severity: "error",
      from: { path: "^src/components/", pathNot: TESTS },
      to: { path: "^src/[^/]+$", pathNot: "^src/(host|types)\\.ts$" },
    },
    {
      name: "wire-decoders-stay-in-server-sync",
      comment:
        "Server JSON becomes typed board data only inside src/engine/server-sync, so everything outside can trust its types. Add a DeskClient method that returns the decoded value, or a parser in cardContent.ts for a card's stored content, and call that. Event types and names are in deskEvents.ts. The tldrImport files are exempt because they check a foreign file with the same guards.",
      severity: "error",
      from: { path: "^src/", pathNot: `^src/engine/server-sync/|^src/engine/tldrImport\\w*\\.ts$|${TESTS}` },
      to: { path: "^src/engine/server-sync/(\\w+Decode|wireFields)\\.ts$" },
    },
    {
      name: "references-only-in-tests",
      comment:
        "A *.reference.ts file holds a simple version of an engine function that tests and models/ check the real one against. App code should call the real one, in the file of the same name without .reference.",
      severity: "error",
      from: { pathNot: `${TESTS}|${REFERENCES}` },
      to: { path: REFERENCES },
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
