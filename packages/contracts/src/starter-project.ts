import { isNeverSentToAi } from "./project-files.ts";

function sanitizeStarterTitle(title: string): string {
  const cleaned = title.replace(/[<>&"`]/g, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "Untitled Workspace";
}

const EMPTY_PROJECT_NOTE = "Ready for your first prompt in Browser Builder Studio.";

export function holdsAnApp(files: Readonly<Record<string, string>>): boolean {
  return Object.keys(files).length > 0 && files["src/App.tsx"]?.includes(EMPTY_PROJECT_NOTE) !== true;
}

export function isUntouchedStarter(files: Readonly<Record<string, string>>): boolean {
  const paths = Object.keys(files).filter((filePath) => !isNeverSentToAi(filePath));
  const title = /<title>([^<]*)<\/title>/.exec(files["index.html"] ?? "")?.[1] ?? "";
  const starter = buildStarterFiles(title);
  return paths.length === 0 || (
    paths.length === Object.keys(starter).length && paths.every((filePath) => files[filePath] === starter[filePath])
  );
}

export function buildInitialStarterFiles(title: string): Readonly<Record<string, string>> {
  return buildStarterFiles(sanitizeStarterTitle(title));
}

function buildStarterFiles(safeTitle: string): Readonly<Record<string, string>> {
  return {
    "package.json": `${JSON.stringify(
      {
        name: "vivari-workspace-app",
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: {
          dev: "vite --host 0.0.0.0 --port 5173",
          build: "vite build",
        },
        dependencies: {
          react: "^19.1.0",
          "react-dom": "^19.1.0",
        },
        devDependencies: {
          "@vitejs/plugin-react": "^4.4.1",
          typescript: "^5.8.2",
          vite: "^6.2.5",
        },
      },
      null,
      2,
    )}\n`,
    "vite.config.ts": [
      'import react from "@vitejs/plugin-react";',
      'import { defineConfig } from "vite";',
      'export default defineConfig({ plugins: [react()] });',
      "",
    ].join("\n"),
    "index.html": [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `    <title>${safeTitle}</title>`,
      "  </head>",
      "  <body>",
      '    <div id="root"></div>',
      '    <script type="module" src="/src/main.tsx"></script>',
      "  </body>",
      "</html>",
      "",
    ].join("\n"),
    "src/main.tsx": [
      'import { StrictMode } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { App } from "./App";',
      "",
      'const rootEl = document.getElementById("root");',
      "if (rootEl) {",
      "  createRoot(rootEl).render(",
      "    <StrictMode>",
      "      <App />",
      "    </StrictMode>,",
      "  );",
      "}",
      "",
    ].join("\n"),
    "src/App.tsx": [
      "export function App() {",
      "  return (",
      '    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem", maxWidth: 720, margin: "0 auto" }}>',
      `      <h1>${safeTitle}</h1>`,
      `      <p>${EMPTY_PROJECT_NOTE}</p>`,
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  };
}
