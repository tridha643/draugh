import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`].find((p) => existsSync(p) && !p.endsWith("/")) ?? null;
}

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
    it(`${entry} never statically reaches Pele or the on-demand panels and chrome`, () => {
      const { files, packages } = staticGraph(entry);
      expect(files.has(resolve(SRC, "App.tsx"))).toBe(true);
      expect(packages.has("react-dom")).toBe(true);
      expect(packages.has("pele")).toBe(false);
      for (const lazy of [
        "engine/peleMermaid.ts",
        "engine/mermaid.ts",
        "engine/diagramLayout.ts",
        "engine/diagramInk.ts",
        "engine/shapeRecognizer.ts",
        "engine/treeLayout.ts",
        "engine/commands.ts",
        "engine/shortcutSheet.ts",
        "components/GenerateDialog.tsx",
        "components/CommandPalette.tsx",
        "components/BoardWelcome.tsx",
        "components/OverflowMenu.tsx",
        "components/LaserOverlay.tsx",
        "components/PhoneMap.tsx",
        "components/PhoneTools.tsx",
        "components/ToolTray.tsx",
        "components/SelectionToolbar.tsx",
        "components/activeToolbar.tsx",
        "components/PdfDialog.tsx",
        "components/SearchBar.tsx",
        "components/AgentWorking.tsx",
        "components/DeepDiveModal.tsx",
        "components/ActivityDrawer.tsx",
        "components/TraceTimeline.tsx",
        "components/FeedPanel.tsx",
        "components/ShortcutsModal.tsx",
        "components/InspectorPanel.tsx",
        "primitives/TraceCard.tsx",
      ]) {
        expect(files.has(resolve(SRC, lazy)), lazy).toBe(false);
      }
    });
  }

  it("GenerateDialog never statically reaches Pele so Embed and Text-to-diagram stay tiny", () => {
    const { files, packages } = staticGraph("components/GenerateDialog.tsx");
    expect(packages.has("pele")).toBe(false);
    expect(files.has(resolve(SRC, "engine/peleMermaid.ts"))).toBe(false);
  });
});
