import { describe, expect, test } from "vitest";
import {
  CloudIntegrationError,
  injectStripePaywallKit,
  injectViralGrowthAssets,
  renderViralOgCardSvg,
} from "../src/index.ts";

describe("renderViralOgCardSvg", () => {
  test("renders XML-escaped 1200x630 SVG social card across themes", () => {
    const svg = renderViralOgCardSvg({
      workspaceId: "ws_123",
      ogTitle: 'Invoice <script>alert("xss")</script> & Billing',
      ogTagline: "Automate Friday's retainers & payouts in < 60 seconds",
      ogAccent: "emerald",
      metricBadge: "2.4x WoW · 4-wk doubling",
      attributionEnabled: true,
      networkOptIn: true,
      referralCode: "maya42",
    });

    expect(svg).toContain('width="1200" height="630" viewBox="0 0 1200 630"');
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp; Billing");
    expect(svg).toContain("2.4x WoW · 4-wk doubling");
    expect(svg).toContain("Built with Vivari Cloud · Join the Network");
    expect(svg).toContain("ref/maya42");
  });

  test("omits Join the Network callout when attribution is disabled", () => {
    const svg = renderViralOgCardSvg({
      workspaceId: "ws_456",
      ogTitle: "Quiet CRM",
      ogTagline: "Calm customer notes for founders",
      ogAccent: "slate",
      attributionEnabled: false,
      networkOptIn: false,
      referralCode: "quiet",
    });

    expect(svg).toContain("Built with Vivari Cloud");
    expect(svg).not.toContain("Join the Network");
  });
});

describe("injectViralGrowthAssets", () => {
  test("injects OG meta tags, static SVG, and removable badge idempotently into Vite index.html", () => {
    const initialFiles = {
      "package.json": JSON.stringify({ name: "retainer-cockpit", devDependencies: { vite: "^8.0.0" } }),
      "index.html": [
        "<!doctype html>",
        '<html lang="en">',
        "  <head>",
        "    <title>Retainer Cockpit</title>",
        "  </head>",
        "  <body>",
        '    <div id="root"></div>',
        "  </body>",
        "</html>",
      ].join("\n"),
    };

    const first = injectViralGrowthAssets(initialFiles, {
      workspaceId: "ws_vite_1",
      ogTitle: "Retainer Cockpit",
      ogTagline: "Friday invoicing automated in one click",
      ogAccent: "cobalt",
      attributionEnabled: true,
      networkOptIn: true,
      referralCode: "maya-v1",
    });

    expect(first.framework).toBe("vite");
    expect(first.ogImagePath).toBe("/api/growth/og/ws_vite_1.svg");
    expect(first.referralPath).toBe("/api/growth/ref/ws_vite_1?src=badge&ref=maya-v1");
    expect(first.updatedFiles["public/og-card.svg"]).toBe(first.ogCardSvg);
    expect(first.fileOps.map((op) => op.path)).toEqual(["index.html", "public/og-card.svg"]);

    const firstHtml = first.updatedFiles["index.html"] ?? "";
    expect(firstHtml).toContain('property="og:title" content="Retainer Cockpit"');
    expect(firstHtml).toContain('property="og:image" content="/api/growth/og/ws_vite_1.svg"');
    expect(firstHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(firstHtml).toContain("Built with Vivari Cloud · Join the Network");
    expect(firstHtml).toContain('href="/api/growth/ref/ws_vite_1?src=badge&amp;ref=maya-v1"');

    const second = injectViralGrowthAssets(first.updatedFiles, {
      workspaceId: "ws_vite_1",
      ogTitle: "Retainer Cockpit Pro",
      ogTagline: "Now with automatic Stripe paywalls",
      ogAccent: "amber",
      attributionEnabled: true,
      networkOptIn: true,
      referralCode: "maya-v2",
      appOrigin: "https://app.vivari.test/",
    });

    const secondHtml = second.updatedFiles["index.html"] ?? "";
    expect(secondHtml.match(/property="og:title"/g)).toHaveLength(1);
    expect(secondHtml.match(/data-vivari-network-badge="true"/g)).toHaveLength(1);
    expect(secondHtml).toContain('property="og:title" content="Retainer Cockpit Pro"');
    expect(secondHtml).toContain(
      'property="og:image" content="https://app.vivari.test/api/growth/og/ws_vite_1.svg"',
    );

    const removedBadge = injectViralGrowthAssets(second.updatedFiles, {
      workspaceId: "ws_vite_1",
      ogTitle: "Retainer Cockpit Pro",
      ogTagline: "White-label mode",
      ogAccent: "slate",
      attributionEnabled: false,
      networkOptIn: false,
      referralCode: "maya-v2",
    });

    const thirdHtml = removedBadge.updatedFiles["index.html"] ?? "";
    expect(thirdHtml).toContain('property="og:title" content="Retainer Cockpit Pro"');
    expect(thirdHtml).not.toContain("data-vivari-network-badge");
    expect(thirdHtml).not.toContain("vivari-viral-badge:start");
  });

  test("injects metadata module and badge component idempotently into Next.js App Router", () => {
    const initialFiles = {
      "package.json": JSON.stringify({ name: "next-growth", dependencies: { next: "16.0.0" } }),
      "src/app/layout.tsx": [
        'import type { ReactNode } from "react";',
        "",
        "export const metadata = {",
        '  title: "Old Starter",',
        "};",
        "",
        "export default function RootLayout({ children }: { readonly children: ReactNode }) {",
        "  return (",
        '    <html lang="en">',
        "      <body>{children}</body>",
        "    </html>",
        "  );",
        "}",
        "",
      ].join("\n"),
    };

    const first = injectViralGrowthAssets(initialFiles, {
      workspaceId: "ws_next_1",
      ogTitle: "SignalBoard",
      ogTagline: "Real-time breakout tracker for micro-SaaS founders",
      ogAccent: "violet",
      attributionEnabled: true,
      networkOptIn: true,
      referralCode: "sig99",
    });

    expect(first.framework).toBe("nextjs");
    expect(first.fileOps.map((op) => op.path)).toEqual([
      "public/og-card.svg",
      "src/app/layout.tsx",
      "src/components/VivariNetworkBadge.tsx",
      "src/lib/vivari-viral-metadata.ts",
    ]);

    const layout = first.updatedFiles["src/app/layout.tsx"] ?? "";
    expect(layout).toContain('import { VIVARI_VIRAL_METADATA } from "../lib/vivari-viral-metadata";');
    expect(layout).toContain("export const metadata = VIVARI_VIRAL_METADATA;");
    expect(layout).toContain("<VivariNetworkBadge />");
    expect(first.updatedFiles["src/lib/vivari-viral-metadata.ts"]).toContain(
      "/api/growth/og/ws_next_1.svg",
    );
    expect(first.updatedFiles["src/components/VivariNetworkBadge.tsx"]).toContain(
      "/api/growth/ref/ws_next_1?src=badge&ref=sig99",
    );

    const second = injectViralGrowthAssets(first.updatedFiles, {
      workspaceId: "ws_next_1",
      ogTitle: "SignalBoard v2",
      ogTagline: "Updated copy",
      ogAccent: "cobalt",
      attributionEnabled: false,
      networkOptIn: false,
      referralCode: "sig99",
    });

    const updatedLayout = second.updatedFiles["src/app/layout.tsx"] ?? "";
    expect(updatedLayout.match(/VIVARI_VIRAL_METADATA/g)).toHaveLength(2);
    expect(updatedLayout).not.toContain("<VivariNetworkBadge />");
    expect(second.updatedFiles["src/components/VivariNetworkBadge.tsx"]).toContain("return null;");
    expect(second.updatedFiles["src/lib/vivari-viral-metadata.ts"]).toContain("SignalBoard v2");
  });
});

describe("injectStripePaywallKit", () => {
  test("injects Vite subscription paywall kit with zero-key sandbox fallback idempotently", () => {
    const viteFiles = {
      "package.json": JSON.stringify({ name: "studio-kit", devDependencies: { vite: "^8.0.0" } }),
      "src/App.tsx": "export default function App() { return <main>Hi</main>; }",
    };

    const result = injectStripePaywallKit(viteFiles, {
      priceUsd: 29,
      billingMode: "subscription",
      productName: "Retainer Pro",
    });

    expect(result.framework).toBe("vite");
    expect(result.fileOps.map((op) => op.path)).toEqual([
      "src/components/StripePaywallCard.tsx",
      "src/lib/stripe-paywall.ts",
    ]);
    expect(result.requiredEnvKeys).toContain("VITE_STRIPE_CHECKOUT_URL");
    expect(result.requiredEnvKeys).toContain("STRIPE_SECRET_KEY");
    expect(result.updatedFiles["src/lib/stripe-paywall.ts"]).toContain('priceDisplay: "$29/mo"');
    expect(result.updatedFiles["src/lib/stripe-paywall.ts"]).toContain('mode: "sandbox"');
    expect(result.updatedFiles["src/components/StripePaywallCard.tsx"]).toContain(
      'data-vivari-stripe-paywall="true"',
    );

    const reapplied = injectStripePaywallKit(result.updatedFiles, {
      priceUsd: 49,
      billingMode: "one_time",
      productName: "Retainer Lifetime",
      features: ["Unlimited invoices", "Custom branding"],
    });
    expect(reapplied.updatedFiles["src/lib/stripe-paywall.ts"]).toContain(
      'priceDisplay: "$49 one-time"',
    );
    expect(reapplied.updatedFiles["src/lib/stripe-paywall.ts"]).toContain("Unlimited invoices");
  });

  test("injects Next.js App Router checkout API route and client paywall card", () => {
    const nextFiles = {
      "package.json": JSON.stringify({ name: "next-saas", dependencies: { next: "16.0.0" } }),
      "app/page.tsx": "export default function Home() { return <main />; }",
    };

    const result = injectStripePaywallKit(nextFiles, {
      priceUsd: 19,
      billingMode: "subscription",
      productName: "Launch Pass",
    });

    expect(result.framework).toBe("nextjs");
    expect(result.fileOps.map((op) => op.path)).toEqual([
      "app/api/checkout/route.ts",
      "components/StripePaywallCard.tsx",
      "lib/stripe-paywall.ts",
    ]);
    const routeCode = result.updatedFiles["app/api/checkout/route.ts"] ?? "";
    expect(routeCode).toContain("STRIPE_SECRET_KEY");
    expect(routeCode).toContain('mode: "sandbox"');
    expect(routeCode).toContain('params.set("mode", "subscription")');
    expect(routeCode).toContain('params.set("line_items[0][price_data][unit_amount]", "1900")');
    expect(routeCode).toContain('recurring][interval]", "month"');
    expect(result.updatedFiles["components/StripePaywallCard.tsx"]).toContain('"use client";');
  });

  test("rejects invalid Stripe paywall config", () => {
    expect(() =>
      injectStripePaywallKit(
        { "index.html": "<p>hi</p>" },
        { priceUsd: 0, billingMode: "one_time", productName: "Broken" },
      ),
    ).toThrow(CloudIntegrationError);

    expect(() =>
      injectStripePaywallKit(
        { "index.html": "<p>hi</p>" },
        { priceUsd: 15, billingMode: "subscription", productName: "   " },
      ),
    ).toThrow(CloudIntegrationError);
  });
});
