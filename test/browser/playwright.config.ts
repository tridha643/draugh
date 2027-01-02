import { defineConfig } from "playwright/test";

export default defineConfig({
  outputDir: "../../node_modules/.cache/playwright",
  forbidOnly: !!process.env["CI"],
  use: { baseURL: "http://127.0.0.1:5178", viewport: { width: 1280, height: 800 } },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    cwd: "../../web",
    command: "npx vite build && npx vite preview --host 127.0.0.1 --port 5178 --strictPort",
    url: "http://127.0.0.1:5178",
    // why: the preview proxies API calls to a running Draugh, and these tests must never reach a real Board.
    env: { DESK_API: "http://127.0.0.1:9" },
  },
});
