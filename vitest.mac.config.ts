import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/mac/**/*.test.ts"],
    environment: "node",
    testTimeout: 60000,
    hookTimeout: 360000,
    pool: "forks"
  }
});
