# Bolt + Vivari Cloud

A hosted, monetizable in-browser full-stack builder built on **Vibestack (`v0.3.4`)** and **Vivari (`@vivari/core@1.3.11`)**.

Start from a calm, ChatGPT-simple home screen, sign in with Google SSO (or launch 1-click **Interactive Demo** mode), optionally connect read-only Gmail & Calendar context for personalized *"Best things to build for you"* suggestions, and transition seamlessly into a live in-browser **Vivari Builder Studio** with hot reload, bounded auto-error-repair, Stripe credit metering, and 1-click Supabase + Vercel cloud deployment.

## Architecture

- **`spec/`** — Formally verified Quint state machines & Dafny proofs (`billingQuota.md`, `contextConsent.md`, `studioSession.md`, `app/`).
- **`apps/app` (`@repo/app`)** — React 19 + Vite 8 + Tailwind v4 SPA (`@repo/design-system`, `@repo/ui`, COOP/COEP + isolated Vivari preview bridge).
- **`apps/api` (`@repo/api`)** — Fetch/Worker-compatible HTTP & SSE server (`127.0.0.1:4325` locally), wiring Google SSO/Demo Auth, Fetch Metadata middleware, Context Intelligence, Frontier AI Gateway, Stripe Billing, Workspaces/Snapshots, and Supabase/Vercel Cloud routes.
- **`packages/contracts` (`@repo/contracts`)** — Shared DTOs plus Day-1 pluggable `AgentRuntimeAdapter` and `ManagedCloudAdapter` interfaces.
- **`packages/db` (`@repo/db`)** — Node 26 `node:sqlite` + Cloudflare D1 store, 16-table schema, AES-256-GCM + HKDF cipher, and typed repositories.
- **`packages/ai-gateway` (`@repo/ai-gateway`)** — Hosted frontier cloud router (OpenRouter primary + direct Anthropic/OpenAI/Gemini + Scale BYOK + local Demo mock + `ElizaOSRuntimeAdapterStub`).
- **`packages/context-engine` (`@repo/context-engine`)** — Ephemeral Gmail/Calendar metadata scrubber + *Maya Lin* Demo fixture.
- **`packages/billing` (`@repo/billing`)** — Margin-safe atomic credit holds, monthly-before-topup settlement, Stripe Checkout/Portal/Webhooks, and Demo Billing Sandbox.
- **`packages/cloud-integrations` (`@repo/cloud-integrations`)** — Supabase Management API v1, Vercel v13 deployment SSE, `DemoCloudAdapter`, and `ElizaCloudAdapterStub`.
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

Click **"Try Interactive Demo"** on the home screen to load *Maya Lin — Product Studio Founder* with seeded Gmail/Calendar workflow suggestions, simulated Stripe billing upgrades/top-ups, live Vivari preview builds, and sandbox Supabase + Vercel deployments without needing any API keys.

## Production Configuration

Copy `.env.example` to `.env` and populate the credentials you want live:

1. **Google SSO & Opt-In Context**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (`openid email profile` at sign-in; `gmail.readonly` & `calendar.readonly` only on explicit opt-in).
2. **Hosted Cloud Models**: `OPENROUTER_API_KEY` (recommended primary router) and/or `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`.
3. **Stripe Billing**: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the four price IDs (`STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_SCALE_MONTHLY`, `STRIPE_PRICE_TOPUP_1000`, `STRIPE_PRICE_TOPUP_5000`).
4. **Encryption**: Set a 32+ character `MASTER_ENCRYPTION_KEY` for AES-256-GCM + HKDF encryption of OAuth and cloud tokens.

## Verification Commands

```bash
pnpm quick          # Workspace typecheck, unit tests, ESLint (0 warnings), Stylelint
pnpm check          # Full Vibestack pipeline: Quint simulation, Dafny proofs, types, tests, Bombadil
pnpm test:deploy    # Offline Cloudflare workerd deployment check via Alchemy v2
pnpm run deploy     # Deploy via Alchemy v2 (alchemy.run.ts)
```

See [docs/ELIZA_ROADMAP.md](docs/ELIZA_ROADMAP.md) for the Phase 2 `elizaOS/eliza` runtime and Eliza Cloud hosting architecture.
