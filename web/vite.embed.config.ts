import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * `mountViewer` as an ES module (`dist-embed/draugh-embed.js`) with React, styles, and fonts bundled in. Panels and
 * dialogs the canvas opens on demand (the Pele-backed Mermaid dialog among them) load from `dist-embed/chunks/`
 * relative to the entry, so a host serves the whole folder.
 */
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: "es2022",
    outDir: "dist-embed",
    emptyOutDir: true,
    sourcemap: false,
    lib: { entry: "src/embed.tsx", formats: ["es"], fileName: () => "draugh-embed.js" },
    rollupOptions: { preserveEntrySignatures: "allow-extension", output: { chunkFileNames: "chunks/[name]-[hash].js" } },
  },
});
