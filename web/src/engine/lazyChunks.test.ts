import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Value imports and re-exports (`import type` / `export type` erase at build time; `import()` splits a chunk). */
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`].find((p) => existsSync(p) && !p.endsWith("/")) ?? null;
}

/** Every module and bare package the entry reaches through static imports, i.e. what lands in its first-paint chunk. */
function staticGraph(entry: string): { readonly files: ReadonlySet<string>; readonly packages: ReadonlySet<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    for (const [, spec = ""] of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      if (!spec.startsWith(".")) packages.add(spec.split("/")[0] ?? spec);
      else if (!spec.includes("?")) {
        const next = resolveLocal(file, spec);
        if (next) visit(next);
      }
    }
  };
  visit(resolve(SRC, entry));
  return { files, packages };
}

describe("first-paint module graph", () => {
  for (const entry of ["main.tsx", "embed.tsx"]) {
    it(`${entry} never statically reaches Pele or the on-demand panels`, () => {
      const { files, packages } = staticGraph(entry);
      expect(files.has(resolve(SRC, "App.tsx"))).toBe(true);
      expect(packages.has("react-dom")).toBe(true);
      expect(packages.has("pele")).toBe(false);
      for (const lazy of ["engine/peleMermaid.ts", "components/GenerateDialog.tsx", "components/DeepDiveModal.tsx", "components/ActivityDrawer.tsx", "components/TraceTimeline.tsx", "components/FeedPanel.tsx", "components/ShortcutsModal.tsx", "engine/shortcutSheet.ts"]) {
        expect(files.has(resolve(SRC, lazy)), lazy).toBe(false);
      }
    });
  }
});
