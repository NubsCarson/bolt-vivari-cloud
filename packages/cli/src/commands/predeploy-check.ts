import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CliContext, CommandResult } from "../runner.ts";
import { inspectVivariReadiness, parseEnvContent } from "./doctor-cloud.ts";

export interface PredeployCheckFlags {
  readonly app?: string;
  readonly "env-file"?: string;
  readonly strict: boolean;
}

export interface PredeployCheckItem {
  readonly id: string;
  readonly status: "pass" | "warn" | "fail";
  readonly label: string;
  readonly detail: string;
  readonly action?: string;
}

export interface PredeployCheckReport {
  readonly offlineOnly: true;
  readonly ready: boolean;
  readonly strictReady: boolean;
  readonly envFileAudited: string | null;
  readonly forwardedEnvKeysCount: number;
  readonly missingFromEnvExample: readonly string[];
  readonly trackedSensitiveFiles: readonly string[];
  readonly checks: readonly PredeployCheckItem[];
}

const DEV_MASTER_KEY_FALLBACK = "bolt-vivari-cloud-local-dev-master-key-v1";

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /sk-or-v1-[A-Za-z0-9]{16,}/,
  /sk_(?:live|test)_[A-Za-z0-9]{10,}/,
  /pk_(?:live|test)_[A-Za-z0-9]{10,}/,
  /whsec_[A-Za-z0-9]{12,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /sk-ant-[A-Za-z0-9]{16,}/,
  /sk-proj-[A-Za-z0-9]{16,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

const OPTIONAL_POSITIVE_INT_KEYS = [
  "FREE_PLATFORM_STARTER_TURNS_PER_USER",
  "FREE_PLATFORM_STARTER_DAILY_CAP",
  "FREE_DAILY_TURN_CAP",
  "MAX_GLOBAL_CONCURRENT_STREAMS",
  "MAX_DO_STORAGE_BYTES",
] as const;

function isTruthyFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
}

function isFalsyFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off";
}

function hasNonEmpty(values: Readonly<Record<string, string>>, key: string): boolean {
  const raw = values[key];
  return typeof raw === "string" && raw.trim().length > 0;
}

function parseOptionalNonNegativeIntStrict(raw: string | undefined):
  | { readonly state: "unset" }
  | { readonly state: "valid"; readonly value: number }
  | { readonly state: "invalid" } {
  if (raw === undefined || raw.trim().length === 0) {
    return { state: "unset" };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { state: "invalid" };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { state: "invalid" };
  }
  return { state: "valid", value: parsed };
}

function parseOptionalPositiveIntStrict(raw: string | undefined):
  | { readonly state: "unset" }
  | { readonly state: "valid"; readonly value: number }
  | { readonly state: "invalid" } {
  const base = parseOptionalNonNegativeIntStrict(raw);
  if (base.state === "valid" && base.value <= 0) {
    return { state: "invalid" };
  }
  return base;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".localhost")
  );
}

export function extractAlchemyForwardedEnvKeys(alchemySource: string): readonly string[] {
  const match = /FORWARDED_ENV_KEYS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(alchemySource);
  if (!match?.[1]) {
    return [];
  }
  const keys: string[] = [];
  for (const item of match[1].matchAll(/"([A-Z0-9_]+)"/g)) {
    const key = item[1];
    if (key) {
      keys.push(key);
    }
  }
  return keys;
}

export function extractEnvFileKeys(raw: string): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const line = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (key) {
      keys.add(key);
    }
  }
  return keys;
}

function detectSecretPatterns(raw: string): boolean {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(raw));
}

function listTrackedSensitiveFiles(rootDir: string): readonly string[] {
  try {
    const stdout = execFileSync("git", ["ls-files", ".env", ".env.local", ".dev.vars"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

export function auditProductionEnvConfig(
  values: Readonly<Record<string, string>>,
): readonly PredeployCheckItem[] {
  const items: PredeployCheckItem[] = [];

  const masterKey = values.MASTER_ENCRYPTION_KEY?.trim() ?? "";
  const masterKeyOk = masterKey.length >= 32 && masterKey !== DEV_MASTER_KEY_FALLBACK;
  items.push({
    id: "prod-master-encryption-key",
    status: masterKeyOk ? "pass" : "fail",
    label: "Master encryption key",
    detail: masterKeyOk
      ? "MASTER_ENCRYPTION_KEY is set (>= 32 chars, non-default)"
      : masterKey === DEV_MASTER_KEY_FALLBACK
        ? "MASTER_ENCRYPTION_KEY matches the local dev fallback key"
        : masterKey.length > 0
          ? "MASTER_ENCRYPTION_KEY is shorter than 32 characters"
          : "MASTER_ENCRYPTION_KEY is missing",
    ...(masterKeyOk
      ? {}
      : { action: "Set a 32+ random char MASTER_ENCRYPTION_KEY (e.g. `openssl rand -hex 32`)" }),
  });

  const demoEnabled = isTruthyFlag(values.ALLOW_DEMO_MODE);
  items.push({
    id: "prod-demo-mode-disabled",
    status: demoEnabled ? "fail" : "pass",
    label: "Demo mode disabled",
    detail: demoEnabled
      ? "ALLOW_DEMO_MODE is explicitly enabled in production config"
      : "ALLOW_DEMO_MODE is disabled (fail-closed in production)",
    ...(demoEnabled
      ? { action: "Set ALLOW_DEMO_MODE=false (or unset it) before production deploy" }
      : {}),
  });

  const inflowDisabled = isFalsyFlag(values.ENFORCE_NET_INFLOW_POOL);
  items.push({
    id: "prod-net-inflow-pool",
    status: inflowDisabled ? "fail" : "pass",
    label: "Net-inflow pool protection",
    detail: inflowDisabled
      ? "ENFORCE_NET_INFLOW_POOL is explicitly disabled"
      : "ENFORCE_NET_INFLOW_POOL is active (fail-closed default true)",
    ...(inflowDisabled
      ? { action: "Set ENFORCE_NET_INFLOW_POOL=true to cap hosted AI spend to confirmed Stripe inflow" }
      : {}),
  });

  const killSwitchOn = isTruthyFlag(values.GLOBAL_AI_KILL_SWITCH);
  items.push({
    id: "prod-kill-switch",
    status: killSwitchOn ? "warn" : "pass",
    label: "Global AI kill switch",
    detail: killSwitchOn
      ? "GLOBAL_AI_KILL_SWITCH=true (all hosted AI and starter turns will return HTTP 503)"
      : "GLOBAL_AI_KILL_SWITCH is off (hosted inference ready)",
    ...(killSwitchOn
      ? { action: "Confirm GLOBAL_AI_KILL_SWITCH=true is intentional before deploying" }
      : {}),
  });

  const dailyCap = parseOptionalNonNegativeIntStrict(values.PROJECT_DAILY_SPEND_CAP_CENTS);
  const totalCap = parseOptionalNonNegativeIntStrict(values.PROJECT_TOTAL_SPEND_CAP_CENTS);
  const spendCapStatus: PredeployCheckItem["status"] =
    dailyCap.state === "invalid" || totalCap.state === "invalid"
      ? "fail"
      : dailyCap.state === "unset" ||
          (dailyCap.state === "valid" && dailyCap.value === 0) ||
          (totalCap.state === "valid" && totalCap.value === 0)
        ? "warn"
        : "pass";
  items.push({
    id: "prod-spend-caps",
    status: spendCapStatus,
    label: "Project spend ceilings",
    detail:
      dailyCap.state === "invalid" || totalCap.state === "invalid"
        ? "Invalid non-integer PROJECT_DAILY_SPEND_CAP_CENTS or PROJECT_TOTAL_SPEND_CAP_CENTS"
        : dailyCap.state === "unset"
          ? "PROJECT_DAILY_SPEND_CAP_CENTS is unset (relying on net-inflow pool only)"
          : `dailyCapCents=${String(dailyCap.value)}, totalCapCents=${totalCap.state === "valid" ? String(totalCap.value) : "unset"}`,
    ...(spendCapStatus === "pass"
      ? {}
      : { action: "Set a positive integer PROJECT_DAILY_SPEND_CAP_CENTS (e.g. 5000 for $50/day)" }),
  });

  const managedProvisioning = isTruthyFlag(values.MANAGED_PROVISIONING_ENABLED);
  const paidByok = isTruthyFlag(values.ALLOW_BYOK_INFERENCE);
  items.push({
    id: "prod-opt-in-flags",
    status: managedProvisioning || paidByok ? "warn" : "pass",
    label: "High-trust opt-in flags",
    detail: `MANAGED_PROVISIONING_ENABLED=${String(managedProvisioning)}, ALLOW_BYOK_INFERENCE=${String(paidByok)}`,
    ...(managedProvisioning || paidByok
      ? { action: "Confirm explicit opt-in for managed provisioning or multi-provider BYOK before deploy" }
      : {}),
  });

  const invalidLimitKeys: string[] = [];
  for (const key of OPTIONAL_POSITIVE_INT_KEYS) {
    const parsed = parseOptionalPositiveIntStrict(values[key]);
    if (parsed.state === "invalid") {
      invalidLimitKeys.push(key);
    }
  }
  items.push({
    id: "prod-numeric-limits",
    status: invalidLimitKeys.length > 0 ? "fail" : "pass",
    label: "Rate, starter, and storage caps",
    detail:
      invalidLimitKeys.length > 0
        ? `Invalid positive integer setting(s): ${invalidLimitKeys.join(", ")}`
        : "All configured starter, turn, concurrency, and DO storage caps are valid positive integers",
    ...(invalidLimitKeys.length > 0
      ? { action: `Fix invalid numeric values for: ${invalidLimitKeys.join(", ")}` }
      : {}),
  });

  const baseUrlRaw = values.APP_BASE_URL?.trim() ?? "";
  const appDomainRaw = values.APP_DOMAIN?.trim() ?? "";
  const googleRedirectRaw = values.GOOGLE_REDIRECT_URI?.trim() ?? "";
  const urlErrors: string[] = [];
  const urlWarnings: string[] = [];
  let parsedBaseUrl: URL | null = null;
  if (!baseUrlRaw) {
    urlWarnings.push("APP_BASE_URL is unset");
  } else {
    try {
      const candidate = new URL(baseUrlRaw);
      parsedBaseUrl = candidate;
      if (candidate.protocol !== "https:") {
        urlErrors.push("APP_BASE_URL must use https:// in production");
      }
      if (isLocalHostname(candidate.hostname)) {
        urlErrors.push("APP_BASE_URL must not point to localhost/loopback in production");
      }
    } catch {
      urlErrors.push("APP_BASE_URL is not a valid URL");
    }
  }
  if (!appDomainRaw) {
    urlWarnings.push("APP_DOMAIN is unset");
  } else if (
    appDomainRaw.includes("://") ||
    appDomainRaw.includes("/") ||
    /\s/.test(appDomainRaw) ||
    isLocalHostname(appDomainRaw) ||
    !appDomainRaw.includes(".")
  ) {
    urlErrors.push("APP_DOMAIN must be a bare public hostname (e.g. vibecel.dev)");
  }
  if (googleRedirectRaw) {
    try {
      const redirectUrl = new URL(googleRedirectRaw);
      if (redirectUrl.protocol !== "https:" || isLocalHostname(redirectUrl.hostname)) {
        urlErrors.push("GOOGLE_REDIRECT_URI must be an https:// public URL in production");
      } else if (parsedBaseUrl && redirectUrl.origin !== parsedBaseUrl.origin) {
        urlErrors.push("GOOGLE_REDIRECT_URI origin must match APP_BASE_URL origin");
      }
    } catch {
      urlErrors.push("GOOGLE_REDIRECT_URI is not a valid URL");
    }
  }
  items.push({
    id: "prod-urls-and-domain",
    status: urlErrors.length > 0 ? "fail" : urlWarnings.length > 0 ? "warn" : "pass",
    label: "Production URLs & domain",
    detail:
      urlErrors.length > 0
        ? urlErrors.join("; ")
        : urlWarnings.length > 0
          ? urlWarnings.join("; ")
          : "APP_BASE_URL, APP_DOMAIN, and GOOGLE_REDIRECT_URI are production-safe HTTPS values",
    ...(urlErrors.length > 0 || urlWarnings.length > 0
      ? { action: "Set APP_DOMAIN=<domain>, APP_BASE_URL=https://<domain>, and matching GOOGLE_REDIRECT_URI" }
      : {}),
  });

  const hasAi =
    hasNonEmpty(values, "OPENROUTER_API_KEY") ||
    hasNonEmpty(values, "ANTHROPIC_API_KEY") ||
    hasNonEmpty(values, "OPENAI_API_KEY") ||
    hasNonEmpty(values, "GEMINI_API_KEY");
  const hasGoogle = hasNonEmpty(values, "GOOGLE_CLIENT_ID") && hasNonEmpty(values, "GOOGLE_CLIENT_SECRET");
  const hasTopups =
    (hasNonEmpty(values, "STRIPE_PRICE_TOPUP_1000") || hasNonEmpty(values, "STRIPE_PRICE_TOPUP_10")) &&
    (((hasNonEmpty(values, "STRIPE_PRICE_TOPUP_2500") || hasNonEmpty(values, "STRIPE_PRICE_TOPUP_25")) &&
      (hasNonEmpty(values, "STRIPE_PRICE_TOPUP_10000") || hasNonEmpty(values, "STRIPE_PRICE_TOPUP_100"))) ||
      hasNonEmpty(values, "STRIPE_PRICE_TOPUP_5000"));
  const hasStripe =
    hasNonEmpty(values, "STRIPE_SECRET_KEY") &&
    hasNonEmpty(values, "STRIPE_WEBHOOK_SECRET") &&
    (hasNonEmpty(values, "STRIPE_PRICE_PRO_MONTHLY") || hasNonEmpty(values, "STRIPE_PRICE_PRO")) &&
    (hasNonEmpty(values, "STRIPE_PRICE_SCALE_MONTHLY") || hasNonEmpty(values, "STRIPE_PRICE_SCALE")) &&
    hasTopups;
  const missingProviders: string[] = [];
  if (!hasAi) missingProviders.push("Cloud AI key");
  if (!hasGoogle) missingProviders.push("Google OAuth");
  if (!hasStripe) missingProviders.push("Stripe billing/prices");
  items.push({
    id: "prod-cloud-credentials",
    status: missingProviders.length === 0 ? "pass" : "warn",
    label: "Hosted cloud credentials (presence only)",
    detail:
      missingProviders.length === 0
        ? "Cloud AI gateway, Google OAuth, and Stripe billing keys/prices are configured"
        : `Missing production credentials: ${missingProviders.join(", ")}`,
    ...(missingProviders.length === 0
      ? {}
      : { action: "Populate missing keys in your production env file (run `pnpm cli setup-stripe` for price IDs)" }),
  });

  return items;
}

function formatPredeployLines(report: PredeployCheckReport): readonly string[] {
  const scope = report.envFileAudited ? `env=${report.envFileAudited}` : "repo-only (offline)";
  const lines = [
    `Pre-Deploy Readiness (${scope}): ready=${String(report.ready)}, strictReady=${String(report.strictReady)}`,
  ];
  for (const item of report.checks) {
    const tag = item.status === "pass" ? "[PASS]" : item.status === "warn" ? "[WARN]" : "[FAIL]";
    lines.push(`  ${tag} ${item.label} — ${item.detail}`);
    if (item.action) {
      lines.push(`         -> ${item.action}`);
    }
  }
  return lines;
}

export function runPredeployCheck(
  args: { readonly flags: PredeployCheckFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): CommandResult<PredeployCheckReport> {
  const appRel = args.flags.app ?? "apps/app";
  const appDir = path.resolve(ctx.rootDir, appRel);
  const alchemyPath = path.join(ctx.rootDir, "alchemy.run.ts");
  const envExamplePath = path.join(ctx.rootDir, ".env.example");
  const workerEnvPath = path.join(ctx.rootDir, "apps/api/src/worker-env.ts");
  const gitignorePath = path.join(ctx.rootDir, ".gitignore");

  const checks: PredeployCheckItem[] = [];

  const alchemyExists = fs.existsSync(alchemyPath);
  const alchemySource = alchemyExists ? fs.readFileSync(alchemyPath, "utf8") : "";
  const forwardedKeys = extractAlchemyForwardedEnvKeys(alchemySource);
  const requiredDocumentedKeys = [...forwardedKeys, "APP_DOMAIN"];

  const envExampleExists = fs.existsSync(envExamplePath);
  const envExampleSource = envExampleExists ? fs.readFileSync(envExamplePath, "utf8") : "";
  const envExampleKeys = extractEnvFileKeys(envExampleSource);
  const missingFromEnvExample = requiredDocumentedKeys.filter((key) => !envExampleKeys.has(key));
  const envExampleHasSecret = envExampleExists && detectSecretPatterns(envExampleSource);

  checks.push({
    id: "env-example-parity",
    status:
      alchemyExists &&
      envExampleExists &&
      forwardedKeys.length > 0 &&
      missingFromEnvExample.length === 0 &&
      !envExampleHasSecret
        ? "pass"
        : "fail",
    label: ".env.example ↔ alchemy.run.ts parity",
    detail: !alchemyExists || !envExampleExists
      ? "Missing alchemy.run.ts or .env.example"
      : envExampleHasSecret
        ? ".env.example contains a secret-like token pattern"
        : missingFromEnvExample.length > 0
          ? `Missing from .env.example: ${missingFromEnvExample.join(", ")}`
          : `All ${String(forwardedKeys.length)} FORWARDED_ENV_KEYS + APP_DOMAIN documented with zero secrets`,
    ...(missingFromEnvExample.length > 0
      ? { action: `Document missing env keys in .env.example: ${missingFromEnvExample.join(", ")}` }
      : envExampleHasSecret
        ? { action: "Remove secret-looking tokens from .env.example immediately" }
        : {}),
  });

  const workerEnvSource = fs.existsSync(workerEnvPath)
    ? fs.readFileSync(workerEnvPath, "utf8")
    : alchemySource;
  const hasFailClosedGuards =
    workerEnvSource.includes('out.ALLOW_DEMO_MODE = "false"') &&
    workerEnvSource.includes('out.ALLOW_BYOK_INFERENCE = "false"') &&
    workerEnvSource.includes('out.MANAGED_PROVISIONING_ENABLED = "false"') &&
    workerEnvSource.includes('out.ENFORCE_NET_INFLOW_POOL = "true"');
  checks.push({
    id: "fail-closed-defaults",
    status: hasFailClosedGuards ? "pass" : "fail",
    label: "Fail-closed production worker env guards",
    detail: hasFailClosedGuards
      ? "Production deploys enforce ALLOW_DEMO_MODE=false, ALLOW_BYOK_INFERENCE=false, MANAGED_PROVISIONING_ENABLED=false, ENFORCE_NET_INFLOW_POOL=true"
      : "Missing one or more fail-closed production env guards in worker-env.ts / alchemy.run.ts",
    ...(hasFailClosedGuards
      ? {}
      : { action: "Restore fail-closed production defaults in apps/api/src/worker-env.ts and alchemy.run.ts" }),
  });

  const gitignoreSource = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : "";
  const gitignoreCoversEnv = gitignoreSource
    .split(/\r?\n/)
    .some((line) => line.trim() === ".env");
  const trackedSensitiveFiles = listTrackedSensitiveFiles(ctx.rootDir);
  checks.push({
    id: "env-not-tracked",
    status: gitignoreCoversEnv && trackedSensitiveFiles.length === 0 ? "pass" : "fail",
    label: "Secret env file git hygiene",
    detail:
      trackedSensitiveFiles.length > 0
        ? `Tracked sensitive env file(s): ${trackedSensitiveFiles.join(", ")}`
        : gitignoreCoversEnv
          ? ".env is gitignored and no .env/.env.local/.dev.vars files are tracked"
          : ".gitignore does not ignore .env",
    ...(trackedSensitiveFiles.length > 0 || !gitignoreCoversEnv
      ? { action: "Ensure .env is listed in .gitignore and untrack any staged env files" }
      : {}),
  });

  const vivari = inspectVivariReadiness(appDir);
  const vivariReady =
    vivari.previewBridgeReady &&
    vivari.inspectorInjected &&
    vivari.workerAssetsReady &&
    vivari.bugAShimIntact &&
    vivari.npmPackReady &&
    vivari.publicScriptsReady &&
    vivari.revisionMatches;
  const appBuilt = fs.existsSync(path.join(appDir, "dist/index.html"));
  checks.push({
    id: "vivari-and-dist",
    status: !vivariReady ? "fail" : appBuilt ? "pass" : "warn",
    label: "Vivari assets & built SPA bundle",
    detail: !vivariReady
      ? "Prepared Vivari preview assets or Bug A Request shim missing"
      : appBuilt
        ? "Prepared Vivari assets, Bug A shim, and apps/app/dist/index.html are ready"
        : "Prepared Vivari assets ready, but apps/app/dist/index.html has not been built yet",
    ...(!vivariReady
      ? { action: "Run `pnpm cli prepare-vivari`" }
      : !appBuilt
        ? { action: "Run `pnpm --filter @repo/app build`" }
        : {}),
  });

  let envFileAudited: string | null = null;
  if (args.flags["env-file"]) {
    const resolvedEnvPath = path.resolve(ctx.rootDir, args.flags["env-file"]);
    if (!fs.existsSync(resolvedEnvPath)) {
      return {
        ok: false,
        message: `Env file not found: ${args.flags["env-file"]}`,
        exitCode: 1,
      };
    }
    envFileAudited = path.relative(ctx.rootDir, resolvedEnvPath) || args.flags["env-file"];
    const parsedValues = parseEnvContent(fs.readFileSync(resolvedEnvPath, "utf8"));
    checks.push(...auditProductionEnvConfig(parsedValues));
  }

  const ready = checks.every((item) => item.status !== "fail");
  const strictReady = checks.every((item) => item.status === "pass");
  const report: PredeployCheckReport = {
    offlineOnly: true,
    ready,
    strictReady,
    envFileAudited,
    forwardedEnvKeysCount: forwardedKeys.length,
    missingFromEnvExample,
    trackedSensitiveFiles,
    checks,
  };

  if (!ready) {
    return {
      ok: false,
      message: "Offline pre-deploy readiness check failed.",
      data: report,
      exitCode: 1,
    };
  }
  if (args.flags.strict && !strictReady) {
    return {
      ok: false,
      message: "Strict offline pre-deploy check failed: resolve all warnings before production deploy.",
      data: report,
      exitCode: 1,
    };
  }
  return {
    ok: true,
    data: report,
    lines: formatPredeployLines(report),
  };
}
