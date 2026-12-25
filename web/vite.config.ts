/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type Rollup } from "vite";

const DESK_API = process.env.DESK_API ?? "http://127.0.0.1:4242";

/**
 * Most JS the first paint may load: the entry chunk plus every chunk it imports statically, in Vite's kB
 * (1000 bytes). About 500 kB today; the headroom absorbs normal growth and still trips on a Pele-sized regression.
 */
const INITIAL_JS_BUDGET_KB = 600;

/**
 * Fails the build when the initial JS outgrows its budget. Lazy chunks (the Pele renderer behind the Mermaid
 * dialog, the drawers, the Deep Dive) are excluded: they load on demand.
 */
function initialJsBudget(limitKb: number): Plugin {
  return {
    name: "draugh:initial-js-budget",
    apply: "build",
    generateBundle(_options, bundle) {
      const list = Object.values(bundle).filter((o): o is Rollup.OutputChunk => o.type === "chunk");
      const chunks = new Map(list.map((c) => [c.fileName, c]));
      const seen = new Set<string>();
      const visit = (fileName: string): number => {
        const chunk = chunks.get(fileName);
        if (!chunk || seen.has(fileName)) return 0;
        seen.add(fileName);
        return Buffer.byteLength(chunk.code) + chunk.imports.reduce((sum, f) => sum + visit(f), 0);
      };
      const bytes = list.filter((c) => c.isEntry).reduce((sum, c) => sum + visit(c.fileName), 0);
      if (bytes > limitKb * 1000) this.error(`initial JS is ${(bytes / 1000).toFixed(2)} kB, over the ${limitKb} kB budget`);
    },
  };
}

export default defineConfig({
  plugins: [react(), initialJsBudget(INITIAL_JS_BUDGET_KB)],
  server: {
    port: 5174,
    proxy: {
      // Keys are prefix matches; "^/a/" is a regex so it never captures Vite's own /assets.
      "/v1": { target: DESK_API, changeOrigin: true, ws: true },
      "^/p/": { target: DESK_API, changeOrigin: true },
      "^/a/": { target: DESK_API, changeOrigin: true },
      "/health": { target: DESK_API, changeOrigin: true },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    // The lazy Pele chunk (~720 kB) is the only one past Vite's 500 kB default; the budget above guards first paint.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // React changes far less often than the app, so it gets its own long-cached chunk.
        manualChunks: (id) => (/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:react|react-dom|scheduler)\//.test(id) ? "react" : undefined),
      },
    },
  },
  test: {
    environment: "node",
    // Give each iframe a contentWindow without fetching pages from a live sandbox.
    environmentOptions: {
      happyDOM: { settings: { enableIframePageLoading: true, navigation: { disableChildFrameNavigation: true } } },
    },
    include: ["src/**/*.test.ts"],
  },
});
