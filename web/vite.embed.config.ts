import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** `mountViewer` as one ES module (`dist-embed/draugh-embed.js`) with React, styles, and fonts bundled in. */
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: "es2022",
    outDir: "dist-embed",
    emptyOutDir: true,
    sourcemap: false,
    lib: { entry: "src/embed.tsx", formats: ["es"], fileName: () => "draugh-embed.js" },
  },
});
