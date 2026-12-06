import fs from "node:fs";
import path from "node:path";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import * as Workers from "@alchemy.run/cloudflare/Workers";
import * as Alchemy from "alchemy";
import type { State } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import {
  type HashedAssetDirectory,
  assertStageGuard,
  hashAssetDirectory,
  resolveAlchemyStateLayer,
  resolveStage,
  verifyDeploymentEndpoints,
  workerOnlyProviders,
} from "vibestack/alchemy";
import type { BoltCloudStateDO } from "./apps/api/src/worker.ts";

function loadRepoEnvFiles(repoRoot: string): void {
  for (const fileName of [".env.local", ".env"]) {
    const envPath = path.join(repoRoot, fileName);
    if (fs.existsSync(envPath)) {
      try {
        process.loadEnvFile(envPath);
      } catch {
        continue;
      }
    }
  }
}

loadRepoEnvFiles(import.meta.dirname);

const appDir = path.resolve(import.meta.dirname, "apps/app");
const distDir = path.join(appDir, "dist");
const workerEntry = path.resolve(import.meta.dirname, "apps/api/src/worker.ts");

const FORWARDED_ENV_KEYS = [
  "APP_BASE_URL",
  "ALLOW_DEMO_MODE",
  "ALLOW_BYOK_INFERENCE",
  "FREE_OPENROUTER_BYOK",
  "MANAGED_PROVISIONING_ENABLED",
  "MASTER_ENCRYPTION_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_PRO_MONTHLY",
  "STRIPE_PRICE_SCALE_MONTHLY",
  "STRIPE_PRICE_TOPUP_1000",
  "STRIPE_PRICE_TOPUP_2500",
  "STRIPE_PRICE_TOPUP_10000",
  "STRIPE_PRICE_TOPUP_5000",
  "VIBECLOUD_API_URL",
  "PROJECT_DAILY_SPEND_CAP_CENTS",
  "PROJECT_TOTAL_SPEND_CAP_CENTS",
  "GLOBAL_AI_KILL_SWITCH",
  "ENFORCE_NET_INFLOW_POOL",
  "MAX_DO_STORAGE_BYTES",
  "FREE_DAILY_TURN_CAP",
  "MAX_GLOBAL_CONCURRENT_STREAMS",
  "FREE_PLATFORM_STARTER_ENABLED",
  "FREE_PLATFORM_STARTER_TURNS_PER_USER",
  "FREE_PLATFORM_STARTER_DAILY_CAP",
] as const;

export const WORKER_FIRST_ASSET_PATTERNS = [
  "/api/*",
  "/auth/puter",
  "/auth/puter/",
  "/sw.js",
  "/__vv-bridge.html",
  "/__vv-preview-boot.html",
  "/__vv-preview",
  "/__vv-preview/*",
  "/preview",
  "/preview/*",
] as const;

function forwardedWorkerEnv(isProduction = false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of FORWARDED_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string" && value.trim().length > 0) {
      out[key] = value;
    }
  }
  if (isProduction) {
    if (out.ALLOW_DEMO_MODE?.trim().toLowerCase() !== "true") {
      out.ALLOW_DEMO_MODE = "false";
    }
    if (out.ALLOW_BYOK_INFERENCE?.trim().toLowerCase() !== "true") {
      out.ALLOW_BYOK_INFERENCE = "false";
    }
    if (out.MANAGED_PROVISIONING_ENABLED?.trim().toLowerCase() !== "true") {
      out.MANAGED_PROVISIONING_ENABLED = "false";
    }
  }
  return out;
}

export function buildWorkerDomainConfig(
  customDomain?: string,
): Workers.WorkerDomainConfig | undefined {
  const trimmed = customDomain?.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const previewAlias = trimmed.startsWith("preview.") ? undefined : `preview.${trimmed}`;
  return {
    name: trimmed,
    ...(previewAlias ? { aliases: [previewAlias] } : {}),
  };
}

export function makeBoltCloudWorker(
  assets: HashedAssetDirectory,
  customDomain?: string | Workers.WorkerDomainConfig,
  isProduction = false,
) {
  const domain =
    typeof customDomain === "string" ? buildWorkerDomainConfig(customDomain) : customDomain;
  return Workers.Worker("App", {
    main: workerEntry,
    compatibility: {
      date: "2026-08-01",
      flags: ["nodejs_compat"],
    },
    assets: {
      directory: assets.directory,
      hash: assets.hash,
      notFoundHandling: "single-page-application",
      runWorkerFirst: [...WORKER_FIRST_ASSET_PATTERNS],
    },
    limits: {
      cpuMs: 500,
    },
    observability: {
      enabled: false,
      headSamplingRate: 0.05,
      logs: {
        enabled: false,
        invocationLogs: false,
        persist: false,
        headSamplingRate: 0.05,
      },
    },
    env: {
      BOLT_STATE: Workers.DurableObject<BoltCloudStateDO>("BoltCloudStateDO", {
        className: "BoltCloudStateDO",
        storage: "sqlite",
      }),
      ...forwardedWorkerEnv(isProduction),
    },
    workersDev: true,
    ...(domain ? { domain } : {}),
  });
}

const VerifyApp = Alchemy.Action(
  "VerifyApp",
  (input: { readonly url: string | undefined; readonly assetHash: string }) =>
    Effect.tryPromise(async () => {
      if (!input.url) throw new Error("Deployed worker did not return a URL");
      return verifyDeploymentEndpoints(
        input.url,
        [
          {
            path: "/",
            expectedStatus: 200,
            expectedHeaders: {
              "x-content-type-options": "nosniff",
              "x-frame-options": "DENY",
              "cross-origin-opener-policy": "same-origin",
              "cross-origin-embedder-policy": "require-corp",
            },
            bodyIncludes: ['id="root"'],
          },
          {
            path: "/api/health",
            expectedStatus: 200,
            bodyIncludes: ['"ok":true', '"bolt-vivari-cloud-api"'],
          },
        ],
        { assetHash: input.assetHash },
      );
    }),
);

const providers = await workerOnlyProviders<Providers>({
  from: import.meta.url,
  includeCommands: true,
});

const state = await resolveAlchemyStateLayer<State>({
  from: import.meta.url,
  defaultPrefix: "alchemy/",
});

export default Alchemy.Stack(
  "BoltVivariCloud",
  {
    providers,
    state,
  },
  Effect.gen(function* () {
    const ctx = yield* Alchemy.AlchemyContext;
    const stageName = yield* Alchemy.Stage;
    const stageTarget = resolveStage({ stage: stageName, cwd: import.meta.dirname });
    const customDomain = stageTarget.kind === "production" ? process.env.APP_DOMAIN : undefined;
    const domainConfig = buildWorkerDomainConfig(customDomain);
    const prodDomainConfig = buildWorkerDomainConfig(process.env.APP_DOMAIN);
    assertStageGuard(stageTarget, {
      domains: domainConfig ? [domainConfig.name, ...(domainConfig.aliases ?? [])] : [],
      productionDomains: prodDomainConfig
        ? [prodDomainConfig.name, ...(prodDomainConfig.aliases ?? [])]
        : [],
    });

    const hasPrebuilt = fs.existsSync(path.join(distDir, "index.html"));
    if (hasPrebuilt) {
      const assets = hashAssetDirectory(distDir);
      const app = yield* makeBoltCloudWorker(
        assets,
        domainConfig,
        stageTarget.kind === "production",
      ).pipe(Alchemy.AdoptPolicy.adopt(true));
      if (ctx.dev) {
        return { url: app.url, stage: stageTarget.stage, assetHash: assets.hash };
      }
      const receipt = yield* VerifyApp({ url: app.url, assetHash: assets.hash });
      return { url: app.url, stage: stageTarget.stage, assetHash: assets.hash, receipt };
    }

    const Website = yield* Effect.promise(() => import("@alchemy.run/cloudflare/Website"));
    const app = yield* Website.Vite("App", {
      rootDir: appDir,
      assets: { notFoundHandling: "single-page-application" },
      workersDev: true,
      ...(domainConfig ? { domain: domainConfig } : {}),
    }).pipe(Alchemy.AdoptPolicy.adopt(true));
    if (ctx.dev) {
      return { url: app.url, stage: stageTarget.stage };
    }
    const assetHash = fs.existsSync(path.join(distDir, "index.html"))
      ? hashAssetDirectory(distDir).hash
      : stageTarget.stage;
    const receipt = yield* VerifyApp({ url: app.url, assetHash });
    return { url: app.url, stage: stageTarget.stage, assetHash, receipt };
  }),
);
