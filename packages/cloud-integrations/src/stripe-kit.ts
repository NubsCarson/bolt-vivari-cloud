import type {
  ChatFileAction,
  StripePaywallBillingMode,
  StripePaywallInjectionResult,
  StripePaywallKitConfig,
} from "@repo/contracts";
import { detectFrameworkFromFiles } from "./framework.ts";
import { CloudIntegrationError } from "./types.ts";

function formatPriceDisplay(priceUsd: number, billingMode: StripePaywallBillingMode): string {
  const amount = Number.isInteger(priceUsd) ? String(priceUsd) : priceUsd.toFixed(2);
  return billingMode === "subscription" ? `$${amount}/mo` : `$${amount} one-time`;
}

function resolveFeatures(cfg: StripePaywallKitConfig): readonly string[] {
  const custom = (cfg.features ?? []).map((item) => item.trim()).filter(Boolean);
  if (custom.length > 0) {
    return custom;
  }
  return cfg.billingMode === "subscription"
    ? [
        `Full access to ${cfg.productName.trim()}`,
        "Priority updates and cloud sync",
        "Cancel anytime in 1 click",
      ]
    : [
        `Lifetime unlock for ${cfg.productName.trim()}`,
        "Instant access after checkout",
        "Zero recurring subscription fees",
      ];
}

function buildNextCheckoutRouteSource(cfg: StripePaywallKitConfig): string {
  const unitAmountCents = Math.round(cfg.priceUsd * 100);
  const currency = (cfg.currency ?? "usd").trim().toLowerCase() || "usd";
  const productName = JSON.stringify(cfg.productName.trim());
  const mode = cfg.billingMode === "subscription" ? "subscription" : "payment";
  const recurringLine =
    cfg.billingMode === "subscription"
      ? '  params.set("line_items[0][price_data][recurring][interval]", "month");'
      : "";

  return [
    'import { NextResponse } from "next/server";',
    "",
    "export async function POST(request: Request) {",
    "  const origin = new URL(request.url).origin;",
    "  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();",
    "  if (!stripeKey) {",
    "    return NextResponse.json({",
    '      mode: "sandbox",',
    '      sessionId: `cs_sandbox_${String(Date.now())}`,',
    `      checkoutUrl: \`\${origin}/?checkout=sandbox_success&product=\${encodeURIComponent(${productName})}\`,`,
    "    });",
    "  }",
    "  const params = new URLSearchParams();",
    `  params.set("mode", "${mode}");`,
    '  params.set("success_url", `${origin}/?checkout=success`);',
    '  params.set("cancel_url", `${origin}/?checkout=canceled`);',
    `  params.set("line_items[0][price_data][currency]", "${currency}");`,
    `  params.set("line_items[0][price_data][unit_amount]", "${String(unitAmountCents)}");`,
    `  params.set("line_items[0][price_data][product_data][name]", ${productName});`,
    '  params.set("line_items[0][quantity]", "1");',
    ...(recurringLine ? [recurringLine] : []),
    '  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {',
    '    method: "POST",',
    "    headers: {",
    '      authorization: `Bearer ${stripeKey}`,',
    '      "content-type": "application/x-www-form-urlencoded",',
    "    },",
    "    body: params.toString(),",
    "  });",
    "  if (!response.ok) {",
    '    return NextResponse.json({ error: "Stripe checkout session failed" }, { status: 502 });',
    "  }",
    "  const data = (await response.json()) as { readonly id?: string; readonly url?: string };",
    "  return NextResponse.json({",
    '    mode: "stripe_live",',
    '    sessionId: data.id ?? "",',
    '    checkoutUrl: data.url ?? `${origin}/?checkout=success`,',
    "  });",
    "}",
    "",
  ].join("\n");
}

function buildClientPaywallHelperSource(
  cfg: StripePaywallKitConfig,
  isNextJs: boolean,
): string {
  const productName = JSON.stringify(cfg.productName.trim());
  const priceDisplay = JSON.stringify(formatPriceDisplay(cfg.priceUsd, cfg.billingMode));
  const billingMode = JSON.stringify(cfg.billingMode);
  const features = JSON.stringify(resolveFeatures(cfg));
  const envLookup = isNextJs
    ? "process.env.NEXT_PUBLIC_STRIPE_CHECKOUT_URL"
    : '(import.meta as { readonly env?: Readonly<Record<string, string | undefined>> }).env?.VITE_STRIPE_CHECKOUT_URL';

  return [
    "export interface StripePaywallCheckoutOutcome {",
    '  readonly mode: "stripe_live" | "sandbox";',
    "  readonly checkoutUrl: string;",
    "  readonly sessionId: string;",
    "}",
    "",
    "export const STRIPE_PAYWALL_CONFIG = {",
    `  productName: ${productName},`,
    `  priceUsd: ${String(cfg.priceUsd)},`,
    `  priceDisplay: ${priceDisplay},`,
    `  billingMode: ${billingMode} as const,`,
    `  features: ${features} as readonly string[],`,
    "};",
    "",
    "export async function startStripeCheckout(): Promise<StripePaywallCheckoutOutcome> {",
    `  const directCheckoutUrl = ${envLookup};`,
    '  if (typeof directCheckoutUrl === "string" && directCheckoutUrl.trim().length > 0) {',
    "    return {",
    '      mode: "stripe_live",',
    "      checkoutUrl: directCheckoutUrl.trim(),",
    '      sessionId: "direct_payment_link",',
    "    };",
    "  }",
    "  try {",
    '    const response = await fetch("/api/checkout", { method: "POST" });',
    "    if (response.ok) {",
    "      const payload = (await response.json()) as Partial<StripePaywallCheckoutOutcome>;",
    '      if (typeof payload.checkoutUrl === "string" && payload.checkoutUrl.length > 0) {',
    "        return {",
    '          mode: payload.mode === "stripe_live" ? "stripe_live" : "sandbox",',
    "          checkoutUrl: payload.checkoutUrl,",
    '          sessionId: payload.sessionId ?? "cs_checkout",',
    "        };",
    "      }",
    "    }",
    "  } catch {",
    "    return {",
    '      mode: "sandbox",',
    `      checkoutUrl: \`?checkout=sandbox_success&product=\${encodeURIComponent(STRIPE_PAYWALL_CONFIG.productName)}\`,`,
    '      sessionId: `cs_sandbox_${String(Date.now())}`,',
    "    };",
    "  }",
    "  return {",
    '    mode: "sandbox",',
    `    checkoutUrl: \`?checkout=sandbox_success&product=\${encodeURIComponent(STRIPE_PAYWALL_CONFIG.productName)}\`,`,
    '    sessionId: `cs_sandbox_${String(Date.now())}`,',
    "  };",
    "}",
    "",
  ].join("\n");
}

function buildPaywallCardComponentSource(isNextJs: boolean): string {
  const clientDirective = isNextJs ? ['"use client";', ""] : [];
  return [
    ...clientDirective,
    'import { useState } from "react";',
    'import { startStripeCheckout, STRIPE_PAYWALL_CONFIG } from "../lib/stripe-paywall";',
    "",
    "export function StripePaywallCard() {",
    '  const [status, setStatus] = useState<"idle" | "loading" | "sandbox_paid">("idle");',
    "  const [receipt, setReceipt] = useState<string | null>(null);",
    "",
    "  const handleCheckout = async () => {",
    '    setStatus("loading");',
    "    const result = await startStripeCheckout();",
    '    if (result.mode === "stripe_live" && typeof window !== "undefined") {',
    "      window.location.assign(result.checkoutUrl);",
    "      return;",
    "    }",
    '    setStatus("sandbox_paid");',
    "    setReceipt(`Sandbox checkout verified (${result.sessionId})`);",
    "  };",
    "",
    "  return (",
    '    <section data-vivari-stripe-paywall="true" style={{ border: "1px solid rgba(148, 163, 184, 0.35)", borderRadius: "16px", padding: "24px", maxWidth: "420px" }}>',
    '      <p style={{ fontSize: "12px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", opacity: 0.72 }}>',
    '        {STRIPE_PAYWALL_CONFIG.billingMode === "subscription" ? "Pro Membership" : "One-Time Unlock"}',
    "      </p>",
    '      <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "6px 0" }}>{STRIPE_PAYWALL_CONFIG.productName}</h2>',
    '      <p style={{ fontSize: "30px", fontWeight: 700, margin: "8px 0 16px" }}>{STRIPE_PAYWALL_CONFIG.priceDisplay}</p>',
    '      <ul style={{ margin: "0 0 20px", paddingLeft: "18px", display: "grid", gap: "8px" }}>',
    "        {STRIPE_PAYWALL_CONFIG.features.map((feature) => (",
    "          <li key={feature}>{feature}</li>",
    "        ))}",
    "      </ul>",
    "      <button",
    '        type="button"',
    '        disabled={status === "loading"}',
    "        onClick={() => {",
    "          void handleCheckout();",
    "        }}",
    '        style={{ width: "100%", padding: "12px 16px", borderRadius: "10px", fontWeight: 600, cursor: "pointer" }}',
    "      >",
    '        {status === "loading" ? "Opening checkout..." : status === "sandbox_paid" ? "Unlocked (Sandbox Mode)" : `Get ${STRIPE_PAYWALL_CONFIG.productName}`}',
    "      </button>",
    '      {receipt ? <p style={{ marginTop: "12px", fontSize: "13px", opacity: 0.8 }}>{receipt}</p> : null}',
    "    </section>",
    "  );",
    "}",
    "",
  ].join("\n");
}

export function injectStripePaywallKit(
  files: Readonly<Record<string, string>>,
  cfg: StripePaywallKitConfig,
): StripePaywallInjectionResult {
  const productName = cfg.productName.trim();
  if (!productName) {
    throw new CloudIntegrationError({
      code: "VALIDATION_ERROR",
      message: "Stripe paywall productName must be non-empty",
      statusCode: 400,
      provider: "demo",
    });
  }
  if (!Number.isFinite(cfg.priceUsd) || cfg.priceUsd <= 0 || cfg.priceUsd > 100_000) {
    throw new CloudIntegrationError({
      code: "VALIDATION_ERROR",
      message: "Stripe paywall priceUsd must be a positive number up to 100000",
      statusCode: 400,
      provider: "demo",
    });
  }

  const normalizedCfg: StripePaywallKitConfig = {
    ...cfg,
    productName,
  };
  const detected = detectFrameworkFromFiles(files);
  const isNextJs = detected.framework === "nextjs";
  const usesSrcDir =
    isNextJs && Object.keys(files).some((key) => key.startsWith("src/app/") || key.startsWith("src/components/"));
  const prefix = isNextJs ? (usesSrcDir ? "src/" : "") : "src/";

  const nextFiles: Record<string, string> = { ...files };
  const touchedPaths: string[] = [];

  const helperPath = `${prefix}lib/stripe-paywall.ts`;
  const cardPath = `${prefix}components/StripePaywallCard.tsx`;
  nextFiles[helperPath] = buildClientPaywallHelperSource(normalizedCfg, isNextJs);
  nextFiles[cardPath] = buildPaywallCardComponentSource(isNextJs);
  touchedPaths.push(helperPath, cardPath);

  if (isNextJs) {
    const routePath = `${prefix}app/api/checkout/route.ts`;
    nextFiles[routePath] = buildNextCheckoutRouteSource(normalizedCfg);
    touchedPaths.push(routePath);
  }

  const requiredEnvKeys = isNextJs
    ? ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_CHECKOUT_URL", "STRIPE_PRICE_ID"]
    : ["VITE_STRIPE_CHECKOUT_URL", "STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"];

  const envTemplate: Record<string, string> = {
    STRIPE_SECRET_KEY: "",
    STRIPE_PRICE_ID: "",
    ...(isNextJs
      ? { NEXT_PUBLIC_STRIPE_CHECKOUT_URL: "" }
      : { VITE_STRIPE_CHECKOUT_URL: "" }),
  };

  const fileOps: ChatFileAction[] = touchedPaths
    .sort((left, right) => left.localeCompare(right))
    .map((filePath) => ({
      op: "write",
      path: filePath,
      content: nextFiles[filePath] ?? "",
    }));

  const priceDisplay = formatPriceDisplay(normalizedCfg.priceUsd, normalizedCfg.billingMode);
  return {
    framework: detected.framework,
    fileOps,
    updatedFiles: nextFiles,
    requiredEnvKeys,
    envTemplate,
    summary: `Injected ${detected.framework} Stripe paywall kit for "${productName}" (${priceDisplay}) with zero-key sandbox fallback.`,
  };
}
