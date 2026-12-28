![vibecel — Ship apps without touching grass.](./apps/app/public/og.png)

# `<vibecel/>`

**Ship apps without touching grass.**  
Generate an app from a prompt, preview it live in your browser, and export the workspace as a ZIP.

**Live:** [https://vibecel.dev](https://vibecel.dev) · **Powered by [VibeCloud](https://github.com/lalalune/vibecloud)** · Built on **Vivari (`@vivari/core@1.3.11`)** and **[Vibestack](https://github.com/SlopDotCash/vibestack) (`v0.7.2`)** · **[MIT Licensed](./LICENSE)**

---

## What `<vibecel/>` Ships

- **Instant In-Browser Vivari Studio**: Full-stack Vite and Next.js App Router apps boot, hot-reload, and run inside an isolated browser sandbox (`COOP`/`COEP` + preview bridge) with CodeMirror 6, xterm.js console, responsive Desktop/Tablet/Mobile preview viewports, ZIP export, and bounded 3-attempt auto-repair with 1-click **Fix with AI**.
- **`v0.app` & `bolt.new` UX Parity in Monochrome Craft**: Built on an obsidian (`#060606`) / paper (`#fafafa`) design system (`Inter` + `Fira Code`) featuring a **`⌘K` Command Palette**, **1-click Enhance Prompt**, **Image/Screenshot-to-App** attachments, numbered **Version History** (`v1`, `v2`, ...) with inline file diffs and 1-click Restore, and a Workspace **Env Vars** drawer synced live to `.env.local`.
- **Google sign-in**. Read-only Gmail and Calendar suggestions are built but stay hidden until `GOOGLE_CONTEXT_ENABLED=true`, because Google must approve those scopes first.
- **Hosted AI**. An active **Pro ($20/mo)** or **Scale ($60/mo)** subscription unlocks platform-funded inference. Stripe provides Checkout, billing management, and **$10 / $25 / $100** top-ups. The usage page shows charges and lets you set a monthly spending cap.
- **Free browser studio**. Bring your own OpenRouter key in **Models & BYOK** to build with `openrouter/free`. OpenRouter rate limits apply. The browser runs the preview, and you can export the workspace.
- **Managed provisioning**. VibeCloud backend provisioning is disabled on the public deployment. The repository includes VibeCloud, Supabase, and Vercel adapters.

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
- **`packages/cli` (`@repo/cli`)** — Automation commands (`prepare-vivari`, `verify-vivari`, `predeploy-check`, `setup-stripe`, `doctor-cloud`, `deploy`).
- **`docs/SELF_HOSTED_VS_HOSTED.md`** — Self-Hosted (MIT / BYOK / zero Stripe keys) vs. Hosted (`vibecel.dev`) architecture, plans, cost-safety rails, and operational caveats.
- **`docs/RELEASE_CHECKLIST.md`** — Draft PR #1 reconciliation summary, production env checklist, offline vs. live deploy gates, and emergency circuit breakers.
- **`docs/ELIZA_ROADMAP.md`** — Phase 2A (`elizaOS/eliza`) & Phase 2B (`Eliza Cloud`) migration roadmap.

---

## Local quickstart

Requires **Node 26+** and **pnpm 10+**.

```bash
pnpm install
pnpm cli prepare-vivari
pnpm dev
```

- **App UI**: `http://localhost:5173` (proxying `/api/*` → `http://127.0.0.1:4325`)
- **API Server**: `http://127.0.0.1:4325/api/health`
- **Vibestack Studio**: `http://localhost:4321`

For local development, **Try instant demo** opens a seeded workspace with a Vivari preview and simulated billing. The public deployment has demo mode disabled.

### Local Eliza workspace

Start an Eliza v4 agent host on loopback with a test model provider. Set
`ELIZA_AGENT_URL` to its loopback HTTP origin and `ELIZA_AGENT_TOKEN` to its
local transport token when starting the Vibecel Node API. Open the sandbox
demo and select **New Eliza workspace**. Give Eliza a text prompt to build
or revise the existing Vite app. This pilot accepts edits to `src/App.tsx`.
The local API keeps the Eliza conversation associated with the workspace
across browser refreshes for as long as the API process runs.

---

## Production Configuration & Stripe Setup

Copy `.env.example` to `.env` (auto-loaded via Node 26 `process.loadEnvFile` on local startup) and fill the credentials you want live:

1. **Encryption**: Set a 32+ character `MASTER_ENCRYPTION_KEY` for AES-256-GCM + HKDF encryption of OAuth, BYOK, and cloud tokens.
2. **Hosted Cloud Models**: `OPENROUTER_API_KEY` (recommended primary router) and/or `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`.
3. **Google SSO & Opt-In Context**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`. Set `GOOGLE_CONTEXT_ENABLED=true` only after Google approves the Gmail and Calendar scopes.
4. **Stripe Billing (Unified Dollars-Only)**: Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, then bootstrap all 5 products & prices automatically:
   ```bash
   pnpm cli setup-stripe          # Idempotently creates Pro $20, Scale $60, and $10/$25/$100 top-ups in Stripe & updates .env
   pnpm cli doctor-cloud --verify-live
   ```
5. **VibeCloud Control Plane**. Set `VIBECLOUD_API_URL` to connect the [VibeCloud](https://github.com/lalalune/vibecloud) control plane. `MANAGED_PROVISIONING_ENABLED` is an explicit opt-in for managed provisioning.

### Hosting and payment exposure

The free browser studio uses the customer's OpenRouter key for model calls. Serving the app and storing workspaces can still incur Cloudflare charges. Workers and Durable Objects have separate account-wide spending limits. Usage reporting can lag, and those limits exclude stored data and the Workers Paid subscription fee. [Cloudflare spending limits](https://developers.cloudflare.com/billing/manage/spend-management/)

Stripe can reverse the payment and debit a dispute fee after a customer has used hosted AI. Provider charges already incurred remain payable. An inference budget limits new requests based on the funds and usage known at admission. [Stripe dispute lifecycle](https://docs.stripe.com/disputes/how-disputes-work)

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
pnpm cli predeploy-check    # Offline env parity, fail-closed production safety rails, git hygiene & Vivari check
pnpm cli verify-vivari      # End-to-end live Vivari Vite crash-recovery & Next.js App Router VFS write gate
pnpm run deploy             # Deploy via Alchemy v2 (alchemy.run.ts)
```

---

Powered by **[VibeCloud](https://github.com/lalalune/vibecloud)** · Live at **[vibecel.dev](https://vibecel.dev)** · [Self-Hosted vs. Hosted](docs/SELF_HOSTED_VS_HOSTED.md) · [Release Checklist](docs/RELEASE_CHECKLIST.md) · [MIT License](LICENSE) · See [docs/ELIZA_ROADMAP.md](docs/ELIZA_ROADMAP.md) for the Phase 2 `elizaOS/eliza` runtime and Eliza Cloud hosting roadmap.
