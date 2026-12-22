import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts", "scripts/**/*.test.mjs", "tools/oxlint/conventions/*.test.ts"],
    globalSetup: ["scripts/kyber.mjs"],
    setupFiles: ["test/vitest-setup.ts"],
  },
});
