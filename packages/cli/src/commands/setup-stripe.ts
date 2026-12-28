import fs from "node:fs";
import path from "node:path";
import type { CliContext, CommandResult } from "../runner.ts";

export const STRIPE_DASHBOARD_API_KEYS_URL = "https://dashboard.stripe.com/test/apikeys";

const DEFAULT_STRIPE_API_ORIGIN = "https://api.stripe.com";

export interface StripeCatalogSpec {
  readonly vibecelKey: "pro_monthly" | "scale_monthly" | "topup_1000" | "topup_2500" | "topup_10000";
  readonly envKey:
    | "STRIPE_PRICE_PRO_MONTHLY"
    | "STRIPE_PRICE_SCALE_MONTHLY"
    | "STRIPE_PRICE_TOPUP_1000"
    | "STRIPE_PRICE_TOPUP_2500"
    | "STRIPE_PRICE_TOPUP_10000";
  readonly aliasEnvKey: "STRIPE_PRICE_PRO" | "STRIPE_PRICE_SCALE" | null;
  readonly productName: string;
  readonly productDescription: string;
  readonly unitAmountCents: number;
  readonly currency: "usd";
  readonly recurringInterval: "month" | null;
}

export const VIBECEL_STRIPE_CATALOG: readonly StripeCatalogSpec[] = [
  {
    vibecelKey: "pro_monthly",
    envKey: "STRIPE_PRICE_PRO_MONTHLY",
    aliasEnvKey: "STRIPE_PRICE_PRO",
    productName: "vibecel Pro",
    productDescription:
      "US$20.00 of AI credit every month, smarter coding models, image uploads and up to 50 saved projects. AI use counts at the provider price plus 20%. Renews every month until you cancel.",
    unitAmountCents: 2000,
    currency: "usd",
    recurringInterval: "month",
  },
  {
    vibecelKey: "scale_monthly",
    envKey: "STRIPE_PRICE_SCALE_MONTHLY",
    aliasEnvKey: "STRIPE_PRICE_SCALE",
    productName: "vibecel Scale",
    productDescription:
      "US$60.00 of AI credit every month, top reasoning models, image uploads and up to 500 saved projects. AI use counts at the provider price plus 20%. Renews every month until you cancel.",
    unitAmountCents: 6000,
    currency: "usd",
    recurringInterval: "month",
  },
  {
    vibecelKey: "topup_1000",
    envKey: "STRIPE_PRICE_TOPUP_1000",
    aliasEnvKey: null,
    productName: "vibecel $10 Wallet Top-Up",
    productDescription: "US$10.00 of extra AI credit. Paid once. It never expires.",
    unitAmountCents: 1000,
    currency: "usd",
    recurringInterval: null,
  },
  {
    vibecelKey: "topup_2500",
    envKey: "STRIPE_PRICE_TOPUP_2500",
    aliasEnvKey: null,
    productName: "vibecel $25 Wallet Top-Up",
    productDescription: "US$25.00 of extra AI credit. Paid once. It never expires.",
    unitAmountCents: 2500,
    currency: "usd",
    recurringInterval: null,
  },
  {
    vibecelKey: "topup_10000",
    envKey: "STRIPE_PRICE_TOPUP_10000",
    aliasEnvKey: null,
    productName: "vibecel $100 Wallet Top-Up",
    productDescription: "US$100.00 of extra AI credit. Paid once. It never expires.",
    unitAmountCents: 10000,
    currency: "usd",
    recurringInterval: null,
  },
];

export interface SetupStripeFlags {
  readonly "dry-run": boolean;
  readonly "env-file"?: string;
}

export interface SetupStripeItemResult {
  readonly vibecelKey: StripeCatalogSpec["vibecelKey"];
  readonly envKey: StripeCatalogSpec["envKey"];
  readonly productName: string;
  readonly unitAmountCents: number;
  readonly recurringInterval: "month" | null;
  readonly productId: string | null;
  readonly priceId: string | null;
  readonly productAction: "planned" | "reused" | "updated" | "created";
  readonly priceAction: "planned" | "reused" | "created";
}

export interface SetupStripeReport {
  readonly dryRun: boolean;
  readonly envFile: string;
  readonly stripeKeyConfigured: boolean;
  readonly items: readonly SetupStripeItemResult[];
  readonly writtenKeys: readonly string[];
}

export interface SetupStripeRuntimeOptions {
  readonly fetchImpl?: typeof fetch;
  readonly apiOrigin?: string;
  readonly envOverride?: Readonly<Record<string, string | undefined>>;
}

interface StripeProductObject {
  readonly id: string;
  readonly active?: boolean;
  readonly name?: string;
  readonly description?: string | null;
  readonly metadata?: Readonly<Record<string, string | undefined>>;
}

interface StripePriceObject {
  readonly id: string;
  readonly active?: boolean;
  readonly product: string | { readonly id: string };
  readonly currency?: string;
  readonly unit_amount?: number | null;
  readonly recurring?: { readonly interval?: string } | null;
  readonly metadata?: Readonly<Record<string, string | undefined>>;
}

interface StripeListResponse<T> {
  readonly data: readonly T[];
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

function loadRepoEnvIntoProcess(rootDir: string): void {
  for (const fileName of [".env.local", ".env"]) {
    const envPath = path.join(rootDir, fileName);
    if (!fs.existsSync(envPath)) continue;
    try {
      process.loadEnvFile(envPath);
    } catch {
      continue;
    }
  }
}

function resolveStripeApiKey(
  rootDir: string,
  explicitEnvFile: string | undefined,
  envOverride: Readonly<Record<string, string | undefined>> | undefined,
): string | null {
  if (envOverride) {
    const fromOverride = envOverride.STRIPE_SECRET_KEY?.trim() ?? "";
    if (fromOverride.length > 0) {
      return fromOverride;
    }
  }

  if (explicitEnvFile) {
    const resolved = path.resolve(rootDir, explicitEnvFile);
    if (fs.existsSync(resolved)) {
      const parsed = parseEnvContent(fs.readFileSync(resolved, "utf8"));
      const fromFile = parsed.STRIPE_SECRET_KEY?.trim() ?? "";
      if (fromFile.length > 0) {
        return fromFile;
      }
    }
    if (!envOverride) {
      const fromProcess = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
      return fromProcess.length > 0 ? fromProcess : null;
    }
    return null;
  }

  loadRepoEnvIntoProcess(rootDir);
  const fromProcess = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  return fromProcess.length > 0 ? fromProcess : null;
}

export function updateEnvFileKeys(
  envPath: string,
  updates: Readonly<Record<string, string>>,
): readonly string[] {
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const remaining = new Map<string, string>(Object.entries(updates));
  const updatedLines = lines.map((rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return rawLine;
    }
    const exportPrefix = trimmed.startsWith("export ") ? "export " : "";
    const stripped = exportPrefix ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = stripped.indexOf("=");
    if (eqIndex <= 0) {
      return rawLine;
    }
    const key = stripped.slice(0, eqIndex).trim();
    const nextValue = remaining.get(key);
    if (nextValue === undefined) {
      return rawLine;
    }
    remaining.delete(key);
    return `${exportPrefix}${key}=${nextValue}`;
  });

  for (const [key, value] of remaining.entries()) {
    updatedLines.push(`${key}=${value}`);
  }

  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(envPath, `${updatedLines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
  return Object.keys(updates);
}

async function stripeRequest<T>(input: {
  readonly fetchImpl: typeof fetch;
  readonly apiOrigin: string;
  readonly apiKey: string;
  readonly method: "GET" | "POST";
  readonly pathname: string;
  readonly form?: Readonly<Record<string, string>>;
}): Promise<T> {
  const url = `${input.apiOrigin.replace(/\/+$/, "")}${input.pathname}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${input.apiKey}`,
  };
  let body: string | undefined;
  if (input.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(input.form).toString();
  }
  const response = await input.fetchImpl(url, {
    method: input.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { readonly error?: { readonly message?: string } })
    | null;
  if (!response.ok || !payload) {
    const reason = payload?.error?.message ?? `HTTP ${String(response.status)}`;
    throw new Error(`Stripe API ${input.method} ${input.pathname} failed: ${reason}`);
  }
  return payload;
}

function priceProductId(price: StripePriceObject): string {
  return typeof price.product === "string" ? price.product : price.product.id;
}

function matchesPriceSpec(
  price: StripePriceObject,
  productId: string,
  spec: StripeCatalogSpec,
): boolean {
  if (price.active === false) {
    return false;
  }
  if (priceProductId(price) !== productId) {
    return false;
  }
  if ((price.currency ?? "").toLowerCase() !== spec.currency) {
    return false;
  }
  if (price.unit_amount !== spec.unitAmountCents) {
    return false;
  }
  const interval = price.recurring?.interval ?? null;
  if (interval !== spec.recurringInterval) {
    return false;
  }
  const metaKey = price.metadata?.vibecel_key;
  return metaKey === undefined || metaKey === spec.vibecelKey;
}

function formatLines(report: SetupStripeReport): readonly string[] {
  const header = report.dryRun
    ? `Stripe setup dry-run (${String(report.items.length)} products/prices planned; target=${report.envFile}):`
    : `Stripe setup complete (${String(report.writtenKeys.length)} env keys updated in ${report.envFile}):`;
  const lines = [header];
  for (const item of report.items) {
    const dollars = `$${(item.unitAmountCents / 100).toFixed(item.unitAmountCents % 100 === 0 ? 0 : 2)}`;
    const cadence = item.recurringInterval ? `/${item.recurringInterval}` : " one-time";
    const status = report.dryRun
      ? "planned"
      : `product=${item.productAction}:${item.productId ?? "?"} price=${item.priceAction}:${item.priceId ?? "?"}`;
    lines.push(`  - ${item.envKey} (${item.productName}, ${dollars}${cadence}) -> ${status}`);
  }
  return lines;
}

export async function runSetupStripeWithOptions(
  args: { readonly flags: SetupStripeFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
  options: SetupStripeRuntimeOptions = {},
): Promise<CommandResult<SetupStripeReport>> {
  const dryRun = args.flags["dry-run"];
  const envRel = args.flags["env-file"] ?? ".env";
  const envPath = path.resolve(ctx.rootDir, envRel);
  const apiKey = resolveStripeApiKey(ctx.rootDir, args.flags["env-file"], options.envOverride);

  if (dryRun) {
    const items: SetupStripeItemResult[] = VIBECEL_STRIPE_CATALOG.map((spec) => ({
      vibecelKey: spec.vibecelKey,
      envKey: spec.envKey,
      productName: spec.productName,
      unitAmountCents: spec.unitAmountCents,
      recurringInterval: spec.recurringInterval,
      productId: null,
      priceId: null,
      productAction: "planned",
      priceAction: "planned",
    }));
    const report: SetupStripeReport = {
      dryRun: true,
      envFile: envRel,
      stripeKeyConfigured: apiKey !== null,
      items,
      writtenKeys: [],
    };
    return { ok: true, data: report, lines: formatLines(report) };
  }

  if (!apiKey) {
    return {
      ok: false,
      exitCode: 1,
      message: `STRIPE_SECRET_KEY is not configured. Grab your Stripe test key at ${STRIPE_DASHBOARD_API_KEYS_URL}, add STRIPE_SECRET_KEY=sk_test_... to ${envRel}, and re-run \`pnpm cli setup-stripe\`.`,
      data: {
        dryRun: false,
        envFile: envRel,
        stripeKeyConfigured: false,
        items: [],
        writtenKeys: [],
      },
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const apiOrigin = options.apiOrigin ?? DEFAULT_STRIPE_API_ORIGIN;

  try {
    const productList = await stripeRequest<StripeListResponse<StripeProductObject>>({
      fetchImpl,
      apiOrigin,
      apiKey,
      method: "GET",
      pathname: "/v1/products?active=true&limit=100",
    });
    const priceList = await stripeRequest<StripeListResponse<StripePriceObject>>({
      fetchImpl,
      apiOrigin,
      apiKey,
      method: "GET",
      pathname: "/v1/prices?active=true&limit=100",
    });

    const productsByKey = new Map<string, StripeProductObject>();
    for (const product of productList.data) {
      const key = product.metadata?.vibecel_key;
      if (key && !productsByKey.has(key)) {
        productsByKey.set(key, product);
      }
    }

    const items: SetupStripeItemResult[] = [];
    const envUpdates: Record<string, string> = {};
    const existingEnvKeys = fs.existsSync(envPath)
      ? new Set(Object.keys(parseEnvContent(fs.readFileSync(envPath, "utf8"))))
      : new Set<string>();

    for (const spec of VIBECEL_STRIPE_CATALOG) {
      let product = productsByKey.get(spec.vibecelKey);
      let productAction: "reused" | "updated" | "created" = "reused";
      if (
        product &&
        (product.name !== spec.productName || product.description !== spec.productDescription)
      ) {
        product = await stripeRequest<StripeProductObject>({
          fetchImpl,
          apiOrigin,
          apiKey,
          method: "POST",
          pathname: `/v1/products/${encodeURIComponent(product.id)}`,
          form: { name: spec.productName, description: spec.productDescription },
        });
        productAction = "updated";
      }
      if (!product) {
        product = await stripeRequest<StripeProductObject>({
          fetchImpl,
          apiOrigin,
          apiKey,
          method: "POST",
          pathname: "/v1/products",
          form: {
            name: spec.productName,
            description: spec.productDescription,
            "metadata[vibecel_key]": spec.vibecelKey,
          },
        });
        productAction = "created";
      }

      let price = priceList.data.find((candidate) => matchesPriceSpec(candidate, product.id, spec));
      let priceAction: "reused" | "created" = "reused";
      if (!price) {
        const form: Record<string, string> = {
          product: product.id,
          currency: spec.currency,
          unit_amount: String(spec.unitAmountCents),
          "metadata[vibecel_key]": spec.vibecelKey,
        };
        if (spec.recurringInterval) {
          form["recurring[interval]"] = spec.recurringInterval;
        }
        price = await stripeRequest<StripePriceObject>({
          fetchImpl,
          apiOrigin,
          apiKey,
          method: "POST",
          pathname: "/v1/prices",
          form,
        });
        priceAction = "created";
      }

      envUpdates[spec.envKey] = price.id;
      if (spec.aliasEnvKey && existingEnvKeys.has(spec.aliasEnvKey)) {
        envUpdates[spec.aliasEnvKey] = price.id;
      }

      items.push({
        vibecelKey: spec.vibecelKey,
        envKey: spec.envKey,
        productName: spec.productName,
        unitAmountCents: spec.unitAmountCents,
        recurringInterval: spec.recurringInterval,
        productId: product.id,
        priceId: price.id,
        productAction,
        priceAction,
      });
    }

    const writtenKeys = updateEnvFileKeys(envPath, envUpdates);
    const report: SetupStripeReport = {
      dryRun: false,
      envFile: envRel,
      stripeKeyConfigured: true,
      items,
      writtenKeys,
    };
    return { ok: true, data: report, lines: formatLines(report) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Stripe setup failed";
    return {
      ok: false,
      exitCode: 1,
      message,
      data: {
        dryRun: false,
        envFile: envRel,
        stripeKeyConfigured: true,
        items: [],
        writtenKeys: [],
      },
    };
  }
}

export function runSetupStripe(
  args: { readonly flags: SetupStripeFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): Promise<CommandResult<SetupStripeReport>> {
  return runSetupStripeWithOptions(args, ctx);
}
