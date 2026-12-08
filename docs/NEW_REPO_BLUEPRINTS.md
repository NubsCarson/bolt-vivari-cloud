# Standalone New-Repo Engineering Blueprints (`eliza-ceo` & `vibe-cloud`)

This document specifies the architecture, monorepo layout, security/Human Airgap boundaries, monetization model, and Day-1 scaffold checklists for the **two standalone sibling repositories** that complement `bolt-vivari-cloud` to complete the autonomous portfolio-company flywheel.

---

## 1. Why Separate Repositories?

Keeping `bolt-vivari-cloud` focused on **chat-to-live-app building, built-in viral growth kits, and in-studio `/goal` operator prototyping** while spinning out two dedicated repositories prevents coupling fast-changing browser IDE workflows with 24/7 autonomous daemons or multi-tenant edge infrastructure:

| Repository | Primary Mission | Runtime Footprint | Target Customer |
| --- | --- | --- | --- |
| **`bolt-vivari-cloud`** (this repo) | Prompt → live monetized app with Viral OG cards, Network badge, Stripe Paywall Kit, 6-Week Doubling Radar, and safe in-Studio `/goal` Eliza CEO Emulator | Browser Vivari Studio + Cloudflare Worker API + D1 | Builders, indie founders, product studios launching portfolios of 5+ apps |
| **`eliza-ceo`** (Standalone Repo A) | 24/7 Autonomous Company OS across **any** repo/URL: long-running goal loops, live WebRTC/Zoom AI CEO investor pitches, external GTM connectors, and portfolio capital allocation | Cloudflare Workers + Workflows + Durable Objects + ElizaOS v4 + Bluebox Voice OS / LiveKit WebRTC | Founders operating multi-app portfolios who want an autonomous AI CEO running GTM & fundraising |
| **`vibe-cloud`** (Standalone Repo B) | Managed Vibestack Cloud SaaS ("Email login + 1 Stripe key"): zero Cloudflare/boat.dev setup, multi-tenant Turborepo R2 Remote Cache, managed deploy broker, and hosted Emulator Hub | Cloudflare Workers for Platforms + per-tenant R2 + managed `boat.dev` fleet | Any Vibestack developer or agency wanting 1-command deploy, CI cache, and deterministic emulators |

---

## 2. Unified Three-Repo Flywheel

```mermaid
flowchart LR
  VC["vibe-cloud\n(Zero-Setup Managed Vibestack SaaS:\nR2 Cache + Deploy Broker + Emulator Hub)"]
  BVC["bolt-vivari-cloud\n(Chat-to-App Studio + Viral OG & Network Badge +\n1-Click Stripe Kit + 6-Week Doubling Radar)"]
  EC["eliza-ceo\n(24/7 Autonomous Company OS:\n/goal Loops + GTM Connectors + Video CEO Pitch Room)"]
  NET["The Network\n(Cross-App Referral Directory &\nBuilt-with-Vivari Attribution Loop)"]

  VC -->|"Instant infra, remote cache & emulators"| BVC
  BVC -->|"Ships 5+ monetized, viral-ready apps"| EC
  BVC -->|"Every shared link & badge drives signups"| NET
  EC -->|"Detects >=2x WoW x 6 wks breakout & doubles down"| BVC
  EC -->|"Feeds viral launches & investor demos"| NET
  NET -->|"Compounds new builders & customers"| VC
```

**Core Portfolio Thesis**: Launch 5 focused single-player-utility apps fast in `bolt-vivari-cloud`, embed Viral OG cards + `"Built with Vivari Cloud · Join the Network"` attribution + Stripe Paywalls from Day 1, track weekly active users and revenue on the **6-Week Doubling Radar**, and let `eliza-ceo` systematically double down on whichever app hits **>=2× WoW growth for 4–6 consecutive weeks** — generating its Investor Dossier, accelerator applications, and live Eliza Video CEO pitch room automatically.

---

## 3. Standalone Repo A: `eliza-ceo` (Autonomous Company OS)

### 3.1 Mission & Scope
`eliza-ceo` is a persistent 24/7 autonomous operator that attaches to **any** deployed web app or Git repository (including `bolt-vivari-cloud` workspaces via webhook/API handoff), compiles natural-language `/goal` directives into durable multi-week execution graphs, runs continuous GTM/distribution loops, monitors portfolio doubling velocity, and represents the breakout company as a transparently disclosed **Autonomous AI CEO** in live investor and accelerator pitch sessions.

### 3.2 Monorepo Layout
```text
eliza-ceo/
├── apps/
│   ├── cockpit/                  # Portfolio CEO command center (React + Vite + @repo/ui)
│   │   ├── src/routes/           # Portfolio radar, approval inbox, live pitch room, audit ledger
│   └── daemon/                   # 24/7 Cloudflare Worker + Durable Objects + CF Workflows
│       ├── src/workflows/        # Durable /goal state machines (sleep, retry, webhook resume)
│       ├── src/eliza/            # ElizaOS v4 runtime host (persistent episodic + semantic memory)
│       └── src/connectors/       # Rate-limited X, LinkedIn, HN, Resend, YC/Speedrun adapters
├── packages/
│   ├── goal-compiler/            # /goal DAG planner, KPI evaluator, 6-week doubling detector
│   ├── gtm-agents/               # Specialized ICP researcher, copywriter, outreach & hackathon agents
│   ├── eliza-video-ceo/          # Bluebox Voice OS + LiveKit/WebRTC avatar + live metrics RAG
│   ├── viral-kit/                # Shared dynamic OG card + referral attribution SDK
│   └── airgap-policy/            # 3-tier Human Airgap policy engine & cryptographic approval receipts
├── spec/                         # Vibestack executable specs & safety invariants
└── alchemy.run.ts                # Multi-environment Cloudflare deployment definition
```

### 3.3 Core Subsystems
1. **Durable `/goal` Compiler & Workflow Engine (`packages/goal-compiler` + `apps/daemon`)**:
   - Accepts `/goal` directives and compiles them into the 5 canonical workstreams (`build` → `monetize` → `viral_asset` → `audience_gtm` → `fundraise_dossier`) backed by Cloudflare Workflows for multi-week execution.
   - Evaluates weekly telemetry snapshots (Stripe MRR webhooks, referral clicks, WAU events) to compute WoW multipliers and classify apps into `seed` → `traction` → `breakout` (`>=2× WoW × 4–6 weeks`).
   - Automatically reallocates GTM budget and operator focus to the portfolio breakout app while pausing stagnant experiments.
2. **Eliza Video CEO & Interactive Pitch Room (`packages/eliza-video-ceo`)**:
   - Consumes the `bluebox_voice_webrtc_v1` handoff payload generated by `bolt-vivari-cloud`'s `/goal` engine.
   - **Always transparently disclosed as an Autonomous AI CEO** (explicit opening disclosure line + persistent `"Autonomous AI CEO · Live Verified Metrics"` badge; never impersonates a human).
   - **v1 — Interactive WebRTC Pitch Room (`pitch.<app>`)**: Investors click a single link to enter a low-latency voice + avatar room (Bluebox Voice OS + LiveKit WebRTC + live Stripe/DB metrics RAG) where Eliza delivers the 3-minute pitch, walks through live product telemetry, answers objection Q&A with verified metric citations, and allows the human founder to click **Live Takeover** at any second.
   - **v2 — Live Zoom / Google Meet Bot**: Joins scheduled partner calls only after explicit per-meeting human approval, records full transcript & Q&A provenance, and triggers post-call follow-up drafts into the approval inbox.
3. **3-Tier Human Airgap Policy Engine (`packages/airgap-policy`)**:

| Tier | Scope of Actions | Execution Rule | Audit & Rollback |
| --- | --- | --- | --- |
| **Tier 1 — Autonomous (Emulator / Read-Only)** | Analytics ingestion, ICP research, copy drafting, OG card rendering, Stripe checkout previews, Investor Dossier & Pitch Script updates, full Emulator Mode dry-runs | Runs 24/7 automatically with zero external side effects | Immutable append-only `operator_audit_log` |
| **Tier 2 — Batch 1-Click Approval + Daily Caps** | Live X/LinkedIn/Reddit/HN launches, cold email batches, hackathon & accelerator portal submissions | Queued in Approval Inbox; requires founder 1-click batch approval; enforced per-channel daily rate limits and kill switch | Signed approval receipt (`userId`, `approvedAt`, `artifactHash`) |
| **Tier 3 — Mandatory Per-Action Human Airgap + Live Takeover** | Financial transfers, Stripe pricing/refund mutations, legal/SAFE documents, live investor calendar invites & Zoom/WebRTC pitch calls | Requires explicit single-action confirmation (step-up auth) + live human supervisor takeover button during active calls | Full cryptographic audit trail + instant emergency halt |

### 3.4 Monetization
- **Founder ($79/mo)**: Up to 5 tracked apps, Emulator Mode + Tier-2 GTM approval inbox, automated Investor Dossier.
- **Portfolio Studio ($299/mo)**: Unlimited apps, 24/7 Cloudflare Workflow daemons, Interactive WebRTC Pitch Room (`pitch.<app>`), custom domain & BYOK model keys.
- **Accelerator / Venture Studio (Custom + optional carry/success fee)**: Multi-founder fleet cockpit, white-label demo-day pitch rooms, cohort-wide 6-Week Doubling Radar.

### 3.5 Day-1 Scaffold Checklist (`eliza-ceo`)
1. Initialize Vibestack workspace with `pnpm` monorepo (`apps/cockpit`, `apps/daemon`, `packages/{goal-compiler,gtm-agents,eliza-video-ceo,airgap-policy}`).
2. Import `@repo/contracts/growth` schemas (`OperatorGoal`, `InvestorDossier`, `ElizaPitchScript`, `PortfolioAppMetrics`) as the shared handoff contract with `bolt-vivari-cloud`.
3. Stand up `apps/daemon` with Cloudflare Workflows + D1 audit ledger and wire default `executionMode = "emulator"` with hard enforcement in `packages/airgap-policy`.
4. Implement `GET /pitch/:workspaceId` WebRTC room powered by Bluebox Voice OS MCP/HTTP bridge accepting `bluebox_voice_webrtc_v1` handoff payloads + **Live Takeover** WebSocket control channel.
5. Add full emulator integration tests proving zero outbound HTTP requests occur for Tier-2/Tier-3 actions without a signed approval record.

---

## 4. Standalone Repo B: `vibe-cloud` (Managed Vibestack Cloud SaaS)

### 4.1 Mission & Scope
`vibe-cloud` eliminates every piece of infrastructure friction for Vibestack developers and `bolt-vivari-cloud` exports. Instead of configuring Cloudflare accounts, R2 buckets, API tokens, Turborepo caches, and `boat.dev` boxes by hand, developers authenticate with **"Email login + 1 Stripe key"** (or platform billing) and immediately get hosted remote build caching, 1-command edge deploys, and reusable third-party emulators.

### 4.2 Monorepo Layout
```text
vibe-cloud/
├── apps/
│   ├── console/                  # Developer dashboard (magic-link email auth, API keys, usage, Stripe)
│   ├── edge-cache/               # CF Worker Turborepo Remote Cache HTTP API v8 on per-tenant R2
│   └── deploy-broker/            # CF Workers for Platforms dispatch namespace + managed boat.dev runner
├── packages/
│   ├── emulator-hub/             # Reusable sandbox emulators (Gmail, Calendar, GitHub, Google, Stripe, X)
│   ├── cli-plugin/               # `vibestack cloud login|link|deploy|emulate` CLI package
│   └── tenant-meter/             # Per-tenant R2 egress/storage, build-minute & deploy usage metering
├── spec/                         # Multi-tenant isolation, SHA-256 cache integrity & billing specs
└── alchemy.run.ts                # Workers for Platforms + R2 + D1 infrastructure definition
```

### 4.3 Core Subsystems
1. **Managed Turborepo Remote Cache (`apps/edge-cache`)**:
   - Implements the standard Turborepo Remote Cache HTTP API v8 (`PUT /v8/artifacts/:hash`, `GET /v8/artifacts/:hash`, `HEAD /v8/artifacts/:hash`, `POST /v8/artifacts/events`).
   - Stores artifacts in per-tenant prefixed Cloudflare R2 buckets (`tenants/<tenantId>/<teamSlug>/<hash>`) with mandatory SHA-256 content-digest verification on write and configurable TTL lifecycle cleanup.
   - Zero-config integration: `vibestack cloud link` writes `TURBO_API`, `TURBO_TOKEN`, and `TURBO_TEAM` into local/CI env automatically.
2. **Zero-Setup Deploy Broker (`apps/deploy-broker`)**:
   - Provisions isolated customer Workers inside a Cloudflare **Workers for Platforms** dispatch namespace (`*.vibecloud.app` + custom domain TLS) and manages per-project D1/R2 bindings without requiring the user to own a Cloudflare account.
   - Orchestrates ephemeral `boat.dev` remote build/test boxes on demand, streaming live logs back to the CLI or `bolt-vivari-cloud` Studio.
3. **Hosted Emulator Hub (`packages/emulator-hub`)**:
   - Extracts and standardizes deterministic local + hosted emulators for **Google OAuth / Gmail / Calendar**, **GitHub**, **Stripe Checkout & Webhooks**, and **X / Outbound Social** so every Vibestack app and `eliza-ceo` workflow can run end-to-end tests and founder sandboxes with zero external API keys or risk of accidental external side effects.
4. **CLI Plugin (`packages/cli-plugin`)**:
   - `vibestack cloud login` — Passwordless magic-link email authentication + scoped PAT issuance.
   - `vibestack cloud link` — Binds current repo to a `vibe-cloud` project, enabling R2 remote caching and managed secrets.
   - `vibestack cloud deploy` — Builds on managed `boat.dev` runner (or uploads prebuilt bundle) and deploys atomically to Workers for Platforms with instant rollback.
   - `vibestack cloud emulate` — Launches local/hosted Emulator Hub profiles (`--preset demo-saas`, `--preset eliza-ceo`).

### 4.4 Security & Multi-Tenant Isolation
- **Strict Tenant Isolation**: Every R2 key, D1 database, dispatch Worker script, and encrypted secret is scoped to a verified `tenant_id` with zero cross-tenant fallback; customer runtime Workers execute in separate Workers for Platforms isolates with outbound fetch policy controls.
- **Encrypted Secret Vault**: Customer Stripe/provider keys are AES-256-GCM envelope-encrypted at rest and injected strictly at runtime inside the target tenant isolate — never logged or returned in API responses.
- **Deterministic Billing & Quotas**: Usage events (R2 cache GB, remote build minutes, deployed app invocations) settle atomically via `packages/tenant-meter` and Stripe metered billing with hard spend caps.

### 4.5 Monetization
- **Hobby (Free)**: 5 GB R2 remote cache, 2 deployed apps (`*.vibecloud.app`), unlimited local Emulator Hub.
- **Pro ($29/mo)**: 100 GB R2 remote cache, 20 deployed apps with custom domains, 500 managed `boat.dev` build minutes/mo, hosted Emulator Hub URLs.
- **Team ($99/mo + usage)**: Unlimited seats & apps, dedicated Workers for Platforms namespace, SSO, audit logs, priority `boat.dev` build fleet.

### 4.6 Day-1 Scaffold Checklist (`vibe-cloud`)
1. Initialize Vibestack monorepo (`apps/{console,edge-cache,deploy-broker}`, `packages/{emulator-hub,cli-plugin,tenant-meter}`).
2. Build and test `apps/edge-cache` against real `turbo run build` with SHA-256 digest checks, tenant prefix isolation tests, and R2 TTL rules.
3. Implement `apps/console` with magic-link email login, scoped token creation, and Stripe Checkout + webhook metering.
4. Package `packages/emulator-hub` extracting the Gmail/Calendar/Stripe/X sandbox flows pioneered in `bolt-vivari-cloud` so both `bolt-vivari-cloud` and `eliza-ceo` can consume it as a versioned package.
5. Publish `packages/cli-plugin` (`vibestack cloud login|link|deploy|emulate`) and add a `VibeCloudAdapter` implementing `bolt-vivari-cloud`'s `ManagedCloudAdapter` interface.
