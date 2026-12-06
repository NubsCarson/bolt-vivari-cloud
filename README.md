![vibecel — Ship apps without touching grass.](./apps/app/public/og.png)

# `<vibecel/>`

**Ship apps without touching grass.**  
Prompt a full-stack app, run it live in your browser, and publish in one tab — zero Docker, zero local setup, zero terminal tears.

**Live:** [https://vibecel.dev](https://vibecel.dev) · **Powered by [VibeCloud](https://github.com/lalalune/vibecloud)** · Built on **Vivari (`@vivari/core@1.3.11`)** and **Vibestack (`v0.3.5`)**

---

## What `<vibecel/>` Ships

- **Instant In-Browser Vivari Studio**: Full-stack Vite and Next.js App Router apps boot, hot-reload, and run inside an isolated browser sandbox (`COOP`/`COEP` + preview bridge) with CodeMirror 6, xterm.js console, responsive Desktop/Tablet/Mobile preview viewports, ZIP export, and bounded 3-attempt auto-repair with 1-click **Fix with AI**.
- **`v0.app` & `bolt.new` UX Parity in Monochrome Craft**: Built on an obsidian (`#060606`) / paper (`#fafafa`) design system (`Inter` + `Fira Code`) featuring a **`⌘K` Command Palette**, **1-click Enhance Prompt**, **Image/Screenshot-to-App** attachments, numbered **Version History** (`v1`, `v2`, ...) with inline file diffs and 1-click Restore, and a Workspace **Env Vars** drawer synced live to `.env.local`.
- **Optional Google Context & Zero-Key Instant Demo**: Start immediately with **Try instant demo** (*Maya Lin — Product Studio Founder*), or sign in with Google SSO and optionally grant read-only Gmail & Calendar access (`gmail.readonly`, `calendar.readonly`) for personalized build cards — zero raw email bodies persisted and 1-click revoke & purge.
- **Unified Dollars-Only Billing (No Monopoly Credits)**:
  - **Plans**: **Free (`$0/mo`)**, **Pro (`$20/mo`)**, and **Scale (`$60/mo`)** via live Stripe Checkout, Billing Portal, and signed webhooks.
  - **Transparent Usage**: Exact `Provider + 20% markup = You pay` itemized receipts, **Hard Monthly Spend Cap** controls, non-expiring rollover top-ups (**`$10` / `$25` / `$100`**), and **`$0` encrypted BYOK** (OpenRouter, Anthropic, OpenAI, Gemini).
- **1-Click VibeCloud 4-Pack Backend & Cloud Publish**: Auto-provision a managed **VibeDB + R2 Storage + VibeAuth + VibeAI/VibeBilling** backend straight into your workspace and deploy 1-click to **[VibeCloud](https://github.com/lalalune/vibecloud)** (with Turborepo R2 Cache v8), or connect **Supabase** and **Vercel**.

---

## Architecture

- **`spec/`** — Formally verified Quint state machines & Dafny proofs (`billingQuota.md`, `contextConsent.md`, `studioSession.md`, `app/`).
- **`apps/app` (`@repo/app`)** — React 19 + Vite 8 + Tailwind v4 SPA (`@repo/design-system`, `@repo/ui`, COOP/COEP + isolated Vivari preview bridge), featuring the `<vibecel/>` chat-first Home, 3-tab Studio (`Preview | Code | Console`), `⌘K` Command Palette, Version History, Env Vars drawer, and 1-click Publish modal.
- **`apps/api` (`@repo/api`)** — Fetch/Worker-compatible HTTP & SSE server (`127.0.0.1:4325` locally via `src/main.ts`; Cloudflare Worker + SQLite Durable Object `BoltCloudStateDO` in production via `src/worker.ts`), wiring Google SSO/Demo Auth, Fetch Metadata middleware, Context Intelligence, Frontier AI Gateway, Multimodal Chat & Prompt Enhancer, Snapshot History/Restore, Dollars-Only Stripe Billing, and VibeCloud/Supabase/Vercel routes.
- **`packages/contracts` (`@repo/contracts`)** — Shared DTOs plus Day-1 pluggable `AgentRuntimeAdapter` and `ManagedCloudAdapter` interfaces.
- **`packages/design-system` (`@repo/design-system`)** & **`packages/ui` (`@repo/ui`)** — WCAG AA verified monochrome OKLCH token system (`spec tokens check`) and accessible UI primitives.
- **`packages/db` (`@repo/db`)** — Node 26 `node:sqlite`, Cloudflare Durable Object `SqlStorage`, and D1 stores, AES-256-GCM + HKDF cipher, and typed repositories.
- **`packages/ai-gateway` (`@repo/ai-gateway`)** — Hosted frontier cloud router (OpenRouter primary + direct Anthropic/OpenAI/Gemini + multimodal image forwarding + `$0` encrypted BYOK + zero-key Demo adapter + `ElizaOSRuntimeAdapterStub`).
- **`packages/context-engine` (`@repo/context-engine`)** — Ephemeral Gmail/Calendar metadata scrubber + *Maya Lin* Demo fixture.
- **`packages/billing` (`@repo/billing`)** — Unified Dollars-Only atomic holds, 20% floor-cent markup metering, spend caps, Stripe Checkout/Portal/Webhooks, and Demo Billing Sandbox.
- **`packages/cloud-integrations` (`@repo/cloud-integrations`)** — First-class `VibeCloudBridgeAdapter` (live VibeCloud control plane + 4-pack managed backend provisioning + Turborepo R2 Cache v8 + sandbox fallback), Supabase Management API v1, Vercel v13 deployment SSE, `DemoCloudAdapter`, and `ElizaCloudAdapterStub`.
- **`packages/vivari-studio` (`@repo/vivari-studio`)** — `@vivari/core@1.3.11` browser runtime controller, CodeMirror 6, xterm.js, `.env.local` sync, snapshot remount, Next.js App Router `Request` stream shim, and startup crash recovery.
- **`packages/cli` (`@repo/cli`)** — Automation commands (`prepare-vivari`, `verify-vivari`, `setup-stripe`, `doctor-cloud`, `deploy`).
- **`docs/ELIZA_ROADMAP.md`** — Phase 2A (`elizaOS/eliza`) & Phase 2B (`Eliza Cloud`) migration roadmap.

---

## Quickstart (Zero-Key Instant Demo Mode)

Requires **Node 26+** and **pnpm 10+**.

```bash
pnpm install
pnpm cli prepare-vivari
pnpm dev
```

- **App UI**: `http://localhost:5173` (proxying `/api/*` → `http://127.0.0.1:4325`)
- **API Server**: `http://127.0.0.1:4325/api/health`
- **Vibestack Studio**: `http://localhost:4321`

Click **"Try instant demo"** on the home screen to launch *Maya Lin — Product Studio Founder* with seeded Gmail/Calendar workflow suggestions, live Vivari preview builds, simulated Dollars-Only Stripe upgrades/top-ups, and 1-click VibeCloud / Supabase / Vercel sandbox deploys without any API keys.

---

## Production Configuration & Stripe Setup

Copy `.env.example` to `.env` (auto-loaded via Node 26 `process.loadEnvFile` on local startup) and fill the credentials you want live:

1. **Encryption**: Set a 32+ character `MASTER_ENCRYPTION_KEY` for AES-256-GCM + HKDF encryption of OAuth, BYOK, and cloud tokens.
2. **Hosted Cloud Models**: `OPENROUTER_API_KEY` (recommended primary router) and/or `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`.
3. **Google SSO & Opt-In Context**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.
4. **Stripe Billing (Unified Dollars-Only)**: Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, then bootstrap all 5 products & prices automatically:
   ```bash
   pnpm cli setup-stripe          # Idempotently creates Pro $20, Scale $60, and $10/$25/$100 top-ups in Stripe & updates .env
   pnpm cli doctor-cloud --verify-live
   ```
5. **VibeCloud Control Plane**: Set `VIBECLOUD_API_URL` (defaults to `http://127.0.0.1:4326` locally) to connect 1-click deploys and 4-pack managed backend provisioning to [VibeCloud](https://github.com/lalalune/vibecloud).

---

## Production Deployment (Cloudflare Workers + SQLite Durable Object)

`alchemy.run.ts` deploys the built SPA (`apps/app/dist`, including Vivari WASM/worker `/assets/*`, `/vendor/npm-pack.bin`, and SEO/OG assets) alongside the `apps/api/src/worker.ts` Cloudflare Worker and its SQLite-backed `BoltCloudStateDO` Durable Object (`BOLT_STATE`).

1. **Authenticate Alchemy with Cloudflare**:
   ```bash
   pnpm exec alchemy profile edit --add Cloudflare
   # or export CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
   ```
2. **Prepare assets, build, and verify offline in local `workerd`**:
   ```bash
   pnpm cli prepare-vivari
   pnpm --filter @repo/app build
   pnpm test:deploy
   ```
3. **Plan & deploy via Alchemy v2**:
   ```bash
   export APP_DOMAIN=vibecel.dev
   export APP_BASE_URL=https://vibecel.dev
   pnpm deploy:plan
   pnpm run deploy
   ```
4. **Wildcard Isolated Preview Origin (`*.preview.<domain>`)**:
   - Add proxied Cloudflare DNS records for `preview.<domain>` and `*.preview.<domain>` (`AAAA 100::`) and attach a Worker Route matching `*.preview.<domain>/*` and `preview.<domain>/*` to the deployed `App` Worker.
   - Requests on the main domain receive `COOP: same-origin`, `COEP: require-corp`, `X-Frame-Options: DENY`, and route `/api/*` into `BoltCloudStateDO`.
   - Requests on `preview.*` / `*.preview.*` serve ONLY Vivari's isolated preview bridge (`/sw.js`, `/__vv-bridge.html`, `/__vv-preview-boot.html`) with `COEP: credentialless`, `CORP: cross-origin`, `Service-Worker-Allowed: /`, and hard-block `/api/*` (`404`).

---

## Verification Commands

```bash
pnpm quick                  # Workspace typecheck, unit tests, ESLint (0 warnings), Stylelint
pnpm check                  # Full Vibestack pipeline: Quint simulation, Dafny proofs, types, tests, Bombadil
pnpm test:deploy            # Offline Cloudflare workerd deployment check via Alchemy v2
pnpm cli verify-vivari      # End-to-end live Vivari Vite crash-recovery & Next.js App Router VFS write gate
pnpm run deploy             # Deploy via Alchemy v2 (alchemy.run.ts)
```

---

Powered by **[VibeCloud](https://github.com/lalalune/vibecloud)** · Live at **[vibecel.dev](https://vibecel.dev)** · See [docs/ELIZA_ROADMAP.md](docs/ELIZA_ROADMAP.md) for the Phase 2 `elizaOS/eliza` runtime and Eliza Cloud hosting roadmap.
