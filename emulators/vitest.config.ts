import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["emulators/test/**/*.test.ts"],
  },
});
