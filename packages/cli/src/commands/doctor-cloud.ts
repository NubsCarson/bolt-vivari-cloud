import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliContext, CommandResult } from "../runner.ts";
import { VIVARI_UPSTREAM_REVISION } from "./prepare-vivari.ts";

export interface DoctorCloudFlags {
  readonly app?: string;
  readonly "env-file"?: string;
  readonly strict: boolean;
}

export interface DoctorCheckItem {
  readonly id: string;
  readonly status: "pass" | "warn" | "fail";
  readonly label: string;
  readonly detail: string;
  readonly action?: string;
}

export interface DoctorCloudReport {
  readonly mode: "production-ready" | "demo-sandbox";
  readonly demoReady: boolean;
  readonly productionReady: boolean;
  readonly vivari: {
    readonly previewBridgeReady: boolean;
    readonly inspectorInjected: boolean;
    readonly workerAssetsReady: boolean;
    readonly bugAShimIntact: boolean;
    readonly npmPackReady: boolean;
    readonly publicScriptsReady: boolean;
    readonly revisionMatches: boolean;
  };
  readonly env: {
    readonly loadedFiles: readonly string[];
    readonly masterEncryptionKeyConfigured: boolean;
    readonly masterEncryptionKeyStrong: boolean;
    readonly googleOAuth: {
      readonly clientId: boolean;
      readonly clientSecret: boolean;
      readonly redirectUri: boolean;
      readonly ready: boolean;
    };
    readonly cloudAiGateway: {
      readonly openrouter: boolean;
      readonly anthropic: boolean;
      readonly openai: boolean;
      readonly gemini: boolean;
      readonly anyConfigured: boolean;
    };
    readonly stripe: {
      readonly credentialKey: boolean;
      readonly webhookSigningKey: boolean;
      readonly priceProMonthly: boolean;
      readonly priceScaleMonthly: boolean;
      readonly priceTopup1000: boolean;
      readonly priceTopup5000: boolean;
      readonly liveReady: boolean;
    };
    readonly appUrls: {
      readonly appBaseUrl: boolean;
      readonly apiPort: boolean;
      readonly databasePath: boolean;
    };
  };
  readonly cloudflare: {
    readonly alchemyStackPresent: boolean;
    readonly appBuilt: boolean;
    readonly apiTokenConfigured: boolean;
    readonly accountIdConfigured: boolean;
    readonly wranglerConfigPresent: boolean;
    readonly ready: boolean;
  };
  readonly checks: readonly DoctorCheckItem[];
}

function parseEnvContent(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const line = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) {
      result[key] = value;
    }
  }
  return result;
}

function loadMergedEnv(rootDir: string, explicitEnvFile: string | undefined): {
  readonly values: Readonly<Record<string, string>>;
  readonly loadedFiles: readonly string[];
} {
  const values: Record<string, string> = {};
  const loadedFiles: string[] = [];

  if (explicitEnvFile) {
    const resolved = path.resolve(rootDir, explicitEnvFile);
    if (fs.existsSync(resolved)) {
      Object.assign(values, parseEnvContent(fs.readFileSync(resolved, "utf8")));
      loadedFiles.push(path.relative(rootDir, resolved) || explicitEnvFile);
    }
    return { values, loadedFiles };
  }

  for (const name of [".env", ".env.local", ".dev.vars"]) {
    const candidate = path.join(rootDir, name);
    if (!fs.existsSync(candidate)) continue;
    Object.assign(values, parseEnvContent(fs.readFileSync(candidate, "utf8")));
    loadedFiles.push(name);
  }

  for (const [key, val] of Object.entries(process.env)) {
    if (typeof val === "string" && val.length > 0) {
      values[key] = val;
    }
  }

  return { values, loadedFiles };
}

function hasValue(values: Readonly<Record<string, string>>, key: string): boolean {
  const raw = values[key];
  return typeof raw === "string" && raw.trim().length > 0;
}

function inspectVivariReadiness(appDir: string): DoctorCloudReport["vivari"] {
  const previewDir = path.join(appDir, ".cache/vivari-preview");
  const assetsDir = path.join(appDir, ".cache/vivari-assets");
  const vendorDir = path.join(appDir, ".cache/vivari-vendor");
  const publicDir = path.join(appDir, "public");

  const swPath = path.join(previewDir, "sw.js");
  const previewBridgeReady =
    fs.existsSync(swPath) &&
    fs.existsSync(path.join(previewDir, "__vv-bridge.html")) &&
    fs.existsSync(path.join(previewDir, "__vv-preview-boot.html"));
  const inspectorInjected =
    previewBridgeReady && fs.readFileSync(swPath, "utf8").includes("BOLT_PREVIEW_CHECK");

  const assetEntries = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const kernelWorker = assetEntries.find((name) => name.startsWith("kernel-worker-") && name.endsWith(".js"));
  const processWorker = assetEntries.find((name) => name.startsWith("process-worker-") && name.endsWith(".js"));
  const workerAssetsReady = Boolean(kernelWorker && processWorker);

  let bugAShimIntact = false;
  if (processWorker) {
    const workerSource = fs.readFileSync(path.join(assetsDir, processWorker), "utf8");
    bugAShimIntact =
      workerSource.includes("bolt.vivari.requestBodyShimInstalled") &&
      workerSource.includes("class __VivariRequest extends __VVNativeReq");
  }

  const npmPackReady = fs.existsSync(path.join(vendorDir, "npm-pack.bin"));
  const stampPath = path.join(vendorDir, ".vivari-revision");
  const revisionMatches =
    fs.existsSync(stampPath) && fs.readFileSync(stampPath, "utf8").trim() === VIVARI_UPSTREAM_REVISION;

  const publicScriptsReady =
    fs.existsSync(path.join(publicDir, "inspector-script.js")) &&
    fs.existsSync(path.join(publicDir, "sw.js")) &&
    fs.existsSync(path.join(publicDir, "_headers"));

  return {
    previewBridgeReady,
    inspectorInjected,
    workerAssetsReady,
    bugAShimIntact,
    npmPackReady,
    publicScriptsReady,
    revisionMatches,
  };
}

function buildChecks(
  vivari: DoctorCloudReport["vivari"],
  envSummary: DoctorCloudReport["env"],
  cloudflare: DoctorCloudReport["cloudflare"],
): readonly DoctorCheckItem[] {
  const vivariAllReady =
    vivari.previewBridgeReady &&
    vivari.inspectorInjected &&
    vivari.workerAssetsReady &&
    vivari.bugAShimIntact &&
    vivari.npmPackReady &&
    vivari.publicScriptsReady &&
    vivari.revisionMatches;

  return [
    {
      id: "vivari-assets",
      status: vivariAllReady ? "pass" : "fail",
      label: "Vivari preview assets & Bug A shim",
      detail: vivariAllReady
        ? "Preview SW, bridge HTML, npm pack, and Request body shim are intact"
        : "Missing prepared Vivari preview assets or Request shim",
      ...(vivariAllReady ? {} : { action: "Run `pnpm cli prepare-vivari`" }),
    },
    {
      id: "encryption-key",
      status: envSummary.masterEncryptionKeyStrong ? "pass" : "warn",
      label: "Master encryption key (AES-256-GCM)",
      detail: envSummary.masterEncryptionKeyStrong
        ? "MASTER_ENCRYPTION_KEY configured (>= 32 chars)"
        : envSummary.masterEncryptionKeyConfigured
          ? "MASTER_ENCRYPTION_KEY set but shorter than 32 chars"
          : "Not set (using local dev fallback)",
      ...(envSummary.masterEncryptionKeyStrong
        ? {}
        : { action: "Set MASTER_ENCRYPTION_KEY (>= 32 random chars) in .env" }),
    },
    {
      id: "cloud-ai-gateway",
      status: envSummary.cloudAiGateway.anyConfigured ? "pass" : "warn",
      label: "Hosted Cloud AI Gateway",
      detail: envSummary.cloudAiGateway.anyConfigured
        ? `Configured: ${(["openrouter", "anthropic", "openai", "gemini"] as const).filter((k) => envSummary.cloudAiGateway[k]).join(", ")}`
        : "No cloud LLM keys configured (Demo/Mock runtime active)",
      ...(envSummary.cloudAiGateway.anyConfigured
        ? {}
        : { action: "Set OPENROUTER_API_KEY (or ANTHROPIC/OPENAI/GEMINI key) in .env" }),
    },
    {
      id: "google-oauth",
      status: envSummary.googleOAuth.ready ? "pass" : "warn",
      label: "Google SSO + Gmail/Calendar OAuth",
      detail: envSummary.googleOAuth.ready
        ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET configured"
        : "Not configured (1-click Demo Mode active)",
      ...(envSummary.googleOAuth.ready
        ? {}
        : { action: "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI" }),
    },
    {
      id: "stripe-billing",
      status: envSummary.stripe.liveReady ? "pass" : "warn",
      label: "Stripe billing & credit packs",
      detail: envSummary.stripe.liveReady
        ? "Stripe keys, webhook signing key, and plan/top-up price IDs configured"
        : "Not fully configured (Demo billing sandbox active)",
      ...(envSummary.stripe.liveReady
        ? {}
        : {
            action:
              "Set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_{PRO_MONTHLY,SCALE_MONTHLY,TOPUP_1000,TOPUP_5000}",
          }),
    },
    {
      id: "cloudflare-alchemy",
      status: cloudflare.alchemyStackPresent ? (cloudflare.ready ? "pass" : "warn") : "fail",
      label: "Cloudflare & Alchemy deployment",
      detail: cloudflare.ready
        ? "alchemy.run.ts present, app built, and Cloudflare credentials detected"
        : cloudflare.alchemyStackPresent
          ? `alchemy.run.ts present (appBuilt=${String(cloudflare.appBuilt)}, cfAuth=${String(cloudflare.apiTokenConfigured || cloudflare.wranglerConfigPresent)})`
          : "alchemy.run.ts missing",
      ...(cloudflare.ready
        ? {}
        : { action: "Run `pnpm --filter @repo/app build` and configure CLOUDFLARE_API_TOKEN or `wrangler login`" }),
    },
  ];
}

function formatDoctorLines(report: DoctorCloudReport): readonly string[] {
  const header = `Cloud Doctor: ${report.mode} (demoReady=${String(report.demoReady)}, productionReady=${String(report.productionReady)})`;
  const lines = [header];
  for (const item of report.checks) {
    const tag = item.status === "pass" ? "[PASS]" : item.status === "warn" ? "[WARN]" : "[FAIL]";
    lines.push(`  ${tag} ${item.label} — ${item.detail}`);
    if (item.action) {
      lines.push(`         -> ${item.action}`);
    }
  }
  return lines;
}

export function runDoctorCloud(
  args: { readonly flags: DoctorCloudFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): CommandResult<DoctorCloudReport> {
  const appRel = args.flags.app ?? "apps/app";
  const appDir = path.resolve(ctx.rootDir, appRel);
  const vivari = inspectVivariReadiness(appDir);
  const { values, loadedFiles } = loadMergedEnv(ctx.rootDir, args.flags["env-file"]);

  const masterKeyRaw = values.MASTER_ENCRYPTION_KEY?.trim() ?? "";
  const googleClientId = hasValue(values, "GOOGLE_CLIENT_ID");
  const googleClientSecret = hasValue(values, "GOOGLE_CLIENT_SECRET");
  const googleRedirectUri = hasValue(values, "GOOGLE_REDIRECT_URI");

  const openrouter = hasValue(values, "OPENROUTER_API_KEY");
  const anthropic = hasValue(values, "ANTHROPIC_API_KEY");
  const openai = hasValue(values, "OPENAI_API_KEY");
  const gemini = hasValue(values, "GEMINI_API_KEY");

  const stripeKey = hasValue(values, "STRIPE_SECRET_KEY");
  const stripeWebhook = hasValue(values, "STRIPE_WEBHOOK_SECRET");
  const pricePro = hasValue(values, "STRIPE_PRICE_PRO_MONTHLY");
  const priceScale = hasValue(values, "STRIPE_PRICE_SCALE_MONTHLY");
  const priceTopup1000 = hasValue(values, "STRIPE_PRICE_TOPUP_1000");
  const priceTopup5000 = hasValue(values, "STRIPE_PRICE_TOPUP_5000");

  const envSummary: DoctorCloudReport["env"] = {
    loadedFiles,
    masterEncryptionKeyConfigured: masterKeyRaw.length > 0,
    masterEncryptionKeyStrong: masterKeyRaw.length >= 32,
    googleOAuth: {
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      redirectUri: googleRedirectUri,
      ready: googleClientId && googleClientSecret,
    },
    cloudAiGateway: {
      openrouter,
      anthropic,
      openai,
      gemini,
      anyConfigured: openrouter || anthropic || openai || gemini,
    },
    stripe: {
      credentialKey: stripeKey,
      webhookSigningKey: stripeWebhook,
      priceProMonthly: pricePro,
      priceScaleMonthly: priceScale,
      priceTopup1000,
      priceTopup5000,
      liveReady: stripeKey && stripeWebhook && pricePro && priceScale && priceTopup1000 && priceTopup5000,
    },
    appUrls: {
      appBaseUrl: hasValue(values, "APP_BASE_URL"),
      apiPort: hasValue(values, "API_PORT"),
      databasePath: hasValue(values, "DATABASE_PATH"),
    },
  };

  const alchemyStackPresent = fs.existsSync(path.join(ctx.rootDir, "alchemy.run.ts"));
  const appBuilt = fs.existsSync(path.join(appDir, "dist/index.html"));
  const apiTokenConfigured = hasValue(values, "CLOUDFLARE_API_TOKEN");
  const accountIdConfigured = hasValue(values, "CLOUDFLARE_ACCOUNT_ID");
  const wranglerConfigPresent =
    !args.flags["env-file"] &&
    (fs.existsSync(path.join(os.homedir(), ".wrangler/config/default.toml")) ||
      fs.existsSync(path.join(os.homedir(), "Library/Preferences/.wrangler/config/default.toml")));

  const cloudflare: DoctorCloudReport["cloudflare"] = {
    alchemyStackPresent,
    appBuilt,
    apiTokenConfigured,
    accountIdConfigured,
    wranglerConfigPresent,
    ready: alchemyStackPresent && appBuilt && (apiTokenConfigured || wranglerConfigPresent),
  };

  const checks = buildChecks(vivari, envSummary, cloudflare);
  const demoReady = checks.every((item) => item.status !== "fail");
  const productionReady =
    demoReady &&
    envSummary.masterEncryptionKeyStrong &&
    envSummary.cloudAiGateway.anyConfigured &&
    envSummary.googleOAuth.ready &&
    envSummary.stripe.liveReady &&
    cloudflare.ready;

  const report: DoctorCloudReport = {
    mode: productionReady ? "production-ready" : "demo-sandbox",
    demoReady,
    productionReady,
    vivari,
    env: envSummary,
    cloudflare,
    checks,
  };

  if (!demoReady) {
    return {
      ok: false,
      message: "Required Vivari or Alchemy checks failed. Run `pnpm cli prepare-vivari`.",
      data: report,
      exitCode: 1,
    };
  }
  if (args.flags.strict && !productionReady) {
    return {
      ok: false,
      message: "Strict production readiness check failed: one or more cloud credentials are missing.",
      data: report,
      exitCode: 1,
    };
  }

  return {
    ok: true,
    data: report,
    lines: formatDoctorLines(report),
  };
}
