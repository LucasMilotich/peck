import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30_000, passWithNoTests: false, hookTimeout: 60_000, expect: { poll: { timeout: 6_000 } } },
});
