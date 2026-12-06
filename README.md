# vibecel

**Instant browser apps powered by VibeCloud + Vivari (`@vivari/core@1.3.11`)**, built on **Vibestack (`v0.3.5`)**.

Start from a calm, monochrome home screen (*"Describe an app in plain English, drop in a screenshot, and publish it live in one tab"*), sign in with Google SSO (or launch 1-click **Interactive Demo** mode), optionally connect read-only Gmail & Calendar context for personalized *"Best things to build for you"* suggestions, and transition seamlessly into a live in-browser **Vivari Builder Studio** with hot reload, version history & diff restore, bounded auto-error-repair, Stripe credit metering, Viral OG + Stripe Paywall injection, Eliza CEO `/goal` operator, and **1-click VibeCloud deploy** (with Turborepo R2 Cache v8 and Dollars-Only transparent hosting) alongside Supabase and Vercel.

## Architecture

- **`spec/`** — Formally verified Quint state machines & Dafny proofs (`billingQuota.md`, `contextConsent.md`, `studioSession.md`, `app/`).
- **`apps/app` (`@repo/app`)** — React 19 + Vite 8 + Tailwind v4 SPA (`@repo/design-system`, `@repo/ui`, COOP/COEP + isolated Vivari preview bridge), featuring the `vibecel` monochrome chat-first UX, Portfolio 6-Week Doubling Radar, Command Palette (`⌘K`), Version History + Diff Restore, and first-class **VibeCloud** deploy inside `PublishDialog`.
- **`apps/api` (`@repo/api`)** — Fetch/Worker-compatible HTTP & SSE server (`127.0.0.1:4325` locally via `src/main.ts`; Cloudflare Worker + SQLite Durable Object `BoltCloudStateDO` in production via `src/worker.ts`), wiring Google SSO/Demo Auth, Fetch Metadata middleware, Context Intelligence, Frontier AI Gateway, Stripe Billing, Workspaces/Snapshots, and VibeCloud/Supabase/Vercel Cloud routes.
- **`packages/contracts` (`@repo/contracts`)** — Shared DTOs plus Day-1 pluggable `AgentRuntimeAdapter` and `ManagedCloudAdapter` interfaces.
- **`packages/db` (`@repo/db`)** — Node 26 `node:sqlite`, Cloudflare Durable Object `SqlStorage` (`createDurableObjectSqlDbStore`), and Cloudflare D1 stores, 16-table schema, AES-256-GCM + HKDF cipher, and typed repositories.
- **`packages/ai-gateway` (`@repo/ai-gateway`)** — Hosted frontier cloud router (OpenRouter primary + direct Anthropic/OpenAI/Gemini + Scale BYOK + local Demo mock + `ElizaOSRuntimeAdapterStub`).
- **`packages/context-engine` (`@repo/context-engine`)** — Ephemeral Gmail/Calendar metadata scrubber + *Maya Lin* Demo fixture.
- **`packages/billing` (`@repo/billing`)** — Margin-safe atomic credit holds, monthly-before-topup settlement, Stripe Checkout/Portal/Webhooks, and Demo Billing Sandbox.
- **`packages/cloud-integrations` (`@repo/cloud-integrations`)** — First-class `VibeCloudBridgeAdapter` (live VibeCloud control plane + Turborepo R2 Cache v8 + sandbox fallback), Supabase Management API v1, Vercel v13 deployment SSE, Viral OG / Stripe Paywall injector (`Built with vibecel`), `DemoCloudAdapter`, and `ElizaCloudAdapterStub`.
- **`packages/vivari-studio` (`@repo/vivari-studio`)** — `@vivari/core@1.3.11` browser runtime controller, CodeMirror 6, xterm.js, Next.js App Router `Request` stream shim, and blank-iframe startup crash recovery.
- **`emulators/`** — Stateful Vibestack network-boundary emulators for offline testing.
- **`docs/ELIZA_ROADMAP.md`** — Phase 2A (`elizaOS/eliza`) & Phase 2B (`Eliza Cloud`) migration roadmap.

## Quickstart (Zero-Key Interactive Demo Mode)

Requires **Node 26+** and **pnpm 10+**.

```bash
pnpm install
pnpm cli prepare-vivari
pnpm dev
```

- **App UI**: `http://localhost:5173` (proxying `/api/*` → `http://127.0.0.1:4325`)
- **API Server**: `http://127.0.0.1:4325/api/health`
- **Vibestack Studio**: `http://localhost:4321`

Click **"Try instant demo"** on the home screen to load *Maya Lin — Product Studio Founder* with seeded Gmail/Calendar workflow suggestions, simulated Stripe billing upgrades/top-ups, live Vivari preview builds, and 1-click **VibeCloud** (live when running on `:4326` or instant sandbox fallback), Supabase, and Vercel deployments without needing any API keys.

## Production Configuration

Copy `.env.example` to `.env` and populate the credentials you want live:

1. **VibeCloud Control Plane & R2 Cache**: `VIBECLOUD_API_URL` (defaults to `http://127.0.0.1:4326` in local dev) for live 1-click deploys and Turborepo R2 Cache v8 status probes.
2. **Google SSO & Opt-In Context**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (`openid email profile` at sign-in; `gmail.readonly` & `calendar.readonly` only on explicit opt-in).
3. **Hosted Cloud Models**: `OPENROUTER_API_KEY` (recommended primary router) and/or `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`.
4. **Stripe Billing (Unified Dollars-Only)**: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the five price IDs (`STRIPE_PRICE_PRO_MONTHLY` $20/mo, `STRIPE_PRICE_SCALE_MONTHLY` $60/mo, `STRIPE_PRICE_TOPUP_1000` $10, `STRIPE_PRICE_TOPUP_2500` $25, `STRIPE_PRICE_TOPUP_10000` $100).
5. **Encryption**: Set a 32+ character `MASTER_ENCRYPTION_KEY` for AES-256-GCM + HKDF encryption of OAuth and cloud tokens.

## Production Deployment (Cloudflare Workers + SQLite Durable Object)

`alchemy.run.ts` deploys the built SPA (`apps/app/dist`, including Vivari WASM/worker `/assets/*` and `/vendor/npm-pack.bin`) together with the `apps/api/src/worker.ts` Cloudflare Worker and its SQLite-backed `BoltCloudStateDO` Durable Object (`BOLT_STATE`).

1. **Authenticate Alchemy with Cloudflare**:
   ```bash
   pnpm exec alchemy profile edit --add Cloudflare
   # or export CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
   ```
2. **Prepare assets, build, and verify offline in local `workerd`**:
   ```bash
   pnpm cli prepare-vivari
   pnpm test:deploy
   ```
3. **Plan & deploy via Alchemy v2**:
   ```bash
   export APP_DOMAIN=app.yourdomain.com
   export APP_BASE_URL=https://app.yourdomain.com
   pnpm deploy:plan
   pnpm run deploy
   ```
   All configured env vars from `.env.example` (`MASTER_ENCRYPTION_KEY`, Google OAuth, OpenRouter/Anthropic/OpenAI/Gemini, Stripe keys & price IDs) are forwarded into the Worker environment automatically when set.
4. **Wildcard Isolated Preview Origin (`*.preview.<domain>`)**:
   - In your Cloudflare DNS zone for `yourdomain.com`, add proxied (`Orange Cloud`) DNS records for `preview.yourdomain.com` and `*.preview.yourdomain.com` (e.g., `AAAA` `100::` or `CNAME` to `app.yourdomain.com`) and attach a Worker Route matching `*.preview.yourdomain.com/*` (and `preview.yourdomain.com/*`) to the deployed `App` Worker.
   - Because `apps/api/src/worker.ts` runs with `runWorkerFirst: true`:
     - Requests on `app.yourdomain.com` receive `COOP: same-origin`, `COEP: require-corp`, `X-Frame-Options: DENY`, and `CORP: same-origin` on `/assets/*` and `/vendor/*`; `/api/*` routes directly into `BoltCloudStateDO`.
     - Requests on `preview.*` / `*.preview.*` serve ONLY Vivari's isolated preview bridge (`/sw.js`, `/__vv-bridge.html`, `/__vv-preview-boot.html`) with `COEP: credentialless`, `CORP: cross-origin`, `Service-Worker-Allowed: /`, no `X-Frame-Options`, and hard-block `/api/*` (`404`).

## Verification Commands

```bash
pnpm quick          # Workspace typecheck, unit tests, ESLint (0 warnings), Stylelint
pnpm check          # Full Vibestack pipeline: Quint simulation, Dafny proofs, types, tests, Bombadil
pnpm test:deploy    # Offline Cloudflare workerd deployment check via Alchemy v2
pnpm run deploy     # Deploy via Alchemy v2 (alchemy.run.ts)
```

See [docs/ELIZA_ROADMAP.md](docs/ELIZA_ROADMAP.md) for the Phase 2 `elizaOS/eliza` runtime and Eliza Cloud hosting architecture.
