/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const DESK_API = process.env.DESK_API ?? "http://127.0.0.1:4242";

export default defineConfig({
  plugins: [react()],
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
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
