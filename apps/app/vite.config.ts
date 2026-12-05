import { createReadStream } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import vibelang from "vibelang-vite";
import { vibestackVite } from "vibestack/vite";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";

const PREVIEW_BRIDGE_PATHS = new Set([
  "/sw.js",
  "/__vv-bridge.html",
  "/__vv-preview-boot.html",
]);

function isPreviewHost(hostHeader: string | undefined): boolean {
  const host = hostHeader?.split(":")[0]?.toLowerCase() ?? "";
  return (
    host === "bolt-preview.localhost" ||
    host === "preview.localhost" ||
    host.endsWith(".preview.localhost")
  );
}

function localVivariPreview(): Plugin {
  return {
    name: "local-vivari-preview",
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, res, next) => {
        if (!isPreviewHost(req.headers.host)) {
          next();
          return;
        }
        const pathname = req.url?.split("?")[0] ?? "";
        if (!PREVIEW_BRIDGE_PATHS.has(pathname)) {
          res.statusCode = 404;
          res.end("Vivari preview service worker did not handle the request.");
          return;
        }
        const isScript = pathname === "/sw.js";
        res.setHeader("Content-Type", isScript ? "text/javascript" : "text/html; charset=utf-8");
        res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        res.setHeader("Service-Worker-Allowed", "/");
        const cacheFile = path.resolve(import.meta.dirname, ".cache/vivari-preview", pathname.slice(1));
        const stream = createReadStream(cacheFile);
        stream.on("error", (error) => {
          res.statusCode = 503;
          res.end(error.message);
        });
        stream.pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [localVivariPreview(), vibelang(), react(), tailwindcss(), ...vibestackVite()],
  optimizeDeps: {
    exclude: ["@vivari/core"],
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4325",
        changeOrigin: false,
      },
    },
  },
});
