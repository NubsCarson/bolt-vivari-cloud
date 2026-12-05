import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { project } from "vibestack/testing/vitest";

/** The generated stories: mounted in happy-dom, and played with axe in Chromium. Behaviour is each story's `play`, in its `.meta.tsx`. */
const base = project({ root: import.meta.dirname, plugins: [tailwindcss()] });

export default defineConfig(async (env) => {
  const config = typeof base === "function" ? await base(env) : await base;
  const projects = config.test?.projects;
  if (Array.isArray(projects)) {
    for (const entry of projects) {
      if (entry && typeof entry === "object" && "test" in entry && entry.test?.name === "browser") {
        entry.test.fileParallelism = true;
        if (entry.test.browser) {
          entry.test.browser.trace = process.env.CI || process.env.VITEST_TRACE ? "retain-on-failure" : "off";
        }
      }
    }
  }
  return config;
});
