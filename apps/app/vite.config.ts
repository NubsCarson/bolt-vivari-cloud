import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, statSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import vibelang from "vibelang-vite";
import { vibestackVite } from "vibestack/vite";
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from "vite";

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

function contentTypeForFile(filename: string): string {
  if (filename.endsWith(".js") || filename.endsWith(".mjs")) {
    return "text/javascript; charset=utf-8";
  }
  if (filename.endsWith(".wasm")) {
    return "application/wasm";
  }
  if (filename.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }
  if (filename.endsWith(".html")) {
    return "text/html; charset=utf-8";
  }
  return "application/octet-stream";
}

function serveCachedVivariFile(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): void {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    next();
    return;
  }
  const pathname = req.url?.split("?")[0] ?? "";
  let cacheDir: string | null = null;
  let relativeName = "";
  if (pathname.startsWith("/assets/")) {
    cacheDir = path.resolve(import.meta.dirname, ".cache/vivari-assets");
    relativeName = pathname.slice("/assets/".length);
  } else if (pathname.startsWith("/vendor/")) {
    cacheDir = path.resolve(import.meta.dirname, ".cache/vivari-vendor");
    relativeName = pathname.slice("/vendor/".length);
  }
  if (!cacheDir || !relativeName || path.basename(relativeName) !== relativeName) {
    next();
    return;
  }
  const candidate = path.join(cacheDir, relativeName);
  if (!existsSync(candidate) || !statSync(candidate).isFile()) {
    next();
    return;
  }
  res.setHeader("Content-Type", contentTypeForFile(relativeName));
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  if (method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(candidate);
  stream.on("error", () => {
    res.statusCode = 500;
    res.end();
  });
  stream.pipe(res);
}

function copyVivariCacheDir(sourceDir: string, targetDir: string, overwrite = false): void {
  if (!existsSync(sourceDir)) {
    return;
  }
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith(".")) {
      continue;
    }
    const target = path.join(targetDir, entry.name);
    if (overwrite || !existsSync(target)) {
      copyFileSync(path.join(sourceDir, entry.name), target);
    }
  }
}

function localVivariPreview(): Plugin {
  const attachPreviewMiddleware = (server: ViteDevServer | PreviewServer) => {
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
      res.setHeader("Cross-Origin-Embedder-Policy", isScript ? "credentialless" : "require-corp");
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
  };
  return {
    name: "local-vivari-preview",
    configureServer: attachPreviewMiddleware,
    configurePreviewServer: attachPreviewMiddleware,
  };
}

function requireCurrentPreviewScript(): void {
  const prepared = path.resolve(import.meta.dirname, ".cache/vivari-preview/sw.js");
  if (!existsSync(prepared)) return;
  const script = readFileSync(path.resolve(import.meta.dirname, "public/inspector-script.js"), "utf8");
  const embedded = JSON.stringify(script.replace(/<\/script/gi, "<\\/script")).slice(1, -1);
  if (!readFileSync(prepared, "utf8").includes(embedded)) {
    throw new Error("The preview still has an older inspector-script.js. Run `pnpm cli prepare-vivari --offline`, then build again.");
  }
}

function localVivariAssets(): Plugin {
  let outDir = path.resolve(import.meta.dirname, "dist");
  return {
    name: "local-vivari-assets",
    configResolved(resolved) {
      outDir = path.resolve(resolved.root, resolved.build.outDir);
    },
    configureServer(server: ViteDevServer) {
      server.middlewares.use(serveCachedVivariFile);
    },
    configurePreviewServer(server: PreviewServer) {
      server.middlewares.use(serveCachedVivariFile);
    },
    closeBundle() {
      requireCurrentPreviewScript();
      const appPage = path.join(outDir, "index.html");
      if (existsSync(appPage)) {
        copyFileSync(appPage, path.join(outDir, "404.html"));
      }
      copyVivariCacheDir(
        path.resolve(import.meta.dirname, ".cache/vivari-assets"),
        path.join(outDir, "assets"),
      );
      copyVivariCacheDir(
        path.resolve(import.meta.dirname, ".cache/vivari-vendor"),
        path.join(outDir, "vendor"),
      );
      copyVivariCacheDir(
        path.resolve(import.meta.dirname, ".cache/vivari-preview"),
        path.join(outDir, "__vv-preview"),
        true,
      );
    },
  };
}

function localPublicPages(): Plugin {
  return {
    name: "local-public-pages",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const page = /^\/([a-z-]+)\/?(?:\?.*)?$/.exec(req.url ?? "")?.[1];
        if (page && existsSync(path.resolve(import.meta.dirname, "public", page, "index.html"))) {
          req.url = `/${page}/index.html`;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [localVivariPreview(), localVivariAssets(), localPublicPages(), vibelang(), react(), tailwindcss(), ...vibestackVite()],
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
