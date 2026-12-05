import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["deploy/**/*.test.ts"],
    pool: "threads",
    isolate: false,
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
