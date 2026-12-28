# `<vibecel/>` Release & Production Readiness Checklist

This checklist governs releasing `vibecel` (`vibecel.dev`) from `feat/vibecel-v072-reconciled` to `main` and deploying to Cloudflare Workers + SQLite Durable Objects (`BoltCloudStateDO`) via Alchemy v2.

> **Safety rule:** Never commit `.env`, `.env.local`, or `.dev.vars`. Run all offline gates locally first; execute live Stripe/Cloudflare commands only as an explicit human operator step.

---

## 1. Draft PR #1 Reconciliation Summary (`origin/main..feat/vibecel-v072-reconciled`)

Draft PR #1 currently tracks `next -> main`. Branch `feat/vibecel-v072-reconciled` is a strict fast-forward superset of `origin/next` with all `origin/main` history already merged in:

| Segment | Scope & Key Changes |
| --- | --- |
| `origin/main..origin/next` (Draft PR #1 base, 34 files) | Viral growth loop & dynamic OG/referral routes (`apps/api/src/routes/growth.ts`, `packages/cloud-integrations/src/viral-injector.ts`, `packages/cloud-integrations/src/stripe-kit.ts`), Launch GTM panel, Portfolio Pulse 6-Week Doubling Radar, Eliza CEO `/goal` planner (`packages/ai-gateway/src/growth-planner.ts`, `packages/contracts/src/growth.ts`, `packages/db/src/growth-repositories.ts`), VibeCloud bridge UI (`VibeCloudTabSection.tsx`), and `docs/NEW_REPO_BLUEPRINTS.md`. |
| `38905dd` (`origin/next..HEAD`) | Local loopback Eliza v4 workspace pilot (`apps/api/src/eliza-local.ts`, gated to demo/local mode only) and `apps/api/test/eliza-local.test.ts`. |
| `12f789b` (`origin/next..HEAD`) | Vibestack `v0.3.5 -> v0.4.3` upgrade and lint/check remediation across `apps/api`, `apps/app`, and `packages/db`. |
| `a4785b4` (`origin/next..HEAD`) | Root MIT `LICENSE`, `docs/SELF_HOSTED_VS_HOSTED.md`, and README v0.7.2/OSS links. |
| `f086d81` (`origin/next..HEAD`) | Vibestack `v0.4.3 -> v0.7.2` upgrade, `patches/` for `vibelang@0.0.16`, `vibelang-vite@0.0.16`, and `vibestack@0.7.2`, story citation/a11y fixes, and verified `pnpm check` + `vibestack qa` pass. |
| **Production & OSS polish (this release commit)** | Complete `.env.example` ↔ `alchemy.run.ts` parity (all 32 `FORWARDED_ENV_KEYS` + `APP_DOMAIN`), shared pure `apps/api/src/worker-env.ts` fail-closed defaults, `FREE_OPENROUTER_BYOK` / `FREE_DAILY_TURN_CAP` / `MAX_GLOBAL_CONCURRENT_STREAMS` runtime wiring, `apps/api/test/production-safety.test.ts`, offline `pnpm cli predeploy-check`, root `package.json` `"license": "MIT"`, and this `docs/RELEASE_CHECKLIST.md`. |

### Merging / Updating Draft PR #1 (Manual Operator Step)

1. Verify `git merge-base --is-ancestor origin/main HEAD` and `git merge-base --is-ancestor origin/next HEAD` both exit `0`.
2. Re-run the full Offline Local Gate below on `feat/vibecel-v072-reconciled`.
3. When ready to publish, fast-forward `next` to `feat/vibecel-v072-reconciled` (or open/retarget PR #1 directly from `feat/vibecel-v072-reconciled -> main`), review the diff on GitHub, and mark Draft PR #1 ready for review.

---

## 2. Production Environment Variable Checklist

Use `.env.example` as the authoritative template (`chmod 0600 .env`, gitignored). Never commit real keys.

### Required Core Secrets & URLs

| Variable | Production Requirement |
| --- | --- |
| `APP_DOMAIN` | Bare public hostname (e.g. `vibecel.dev`); `alchemy.run.ts` automatically attaches `preview.<APP_DOMAIN>`. |
| `APP_BASE_URL` | `https://<APP_DOMAIN>` (must be HTTPS and non-localhost). |
| `MASTER_ENCRYPTION_KEY` | 32+ random characters (`openssl rand -hex 32`), distinct from the local dev fallback. |
| `OPENROUTER_API_KEY` | Primary hosted frontier AI router key (plus optional `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Web OAuth credentials with `GOOGLE_REDIRECT_URI=https://<APP_DOMAIN>/api/auth/google/callback`. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Live Stripe secret key and webhook signing secret for `https://<APP_DOMAIN>/api/billing/webhooks/stripe`. |
| `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_SCALE_MONTHLY` | Pro ($20/mo) and Scale ($60/mo) recurring USD price IDs. |
| `STRIPE_PRICE_TOPUP_1000`, `STRIPE_PRICE_TOPUP_2500`, `STRIPE_PRICE_TOPUP_10000` | $10 / $25 / $100 rollover credit pack price IDs (optional legacy `STRIPE_PRICE_TOPUP_5000` alias). |
| `CLOUDFLARE_API_TOKEN` (+ optional `CLOUDFLARE_ACCOUNT_ID`) | Cloudflare Workers & Durable Objects deploy credentials (or Alchemy Cloudflare profile). |

### Fail-Closed Safety Rails & Capacity Caps

| Variable | Fail-Closed Production Default | Purpose |
| --- | --- | --- |
| `ALLOW_DEMO_MODE` | **`false`** (forced by `alchemy.run.ts` in production & `NODE_ENV=production`) | Blocks `/api/auth/demo` (`403 DEMO_DISABLED`) and revokes stale demo cookies. |
| `ENFORCE_NET_INFLOW_POOL` | **`true`** (forced by `alchemy.run.ts` unless explicitly `"false"`) | Caps aggregate hosted AI spend to net confirmed Stripe cash inflow after fees, refunds, and disputes. |
| `PROJECT_DAILY_SPEND_CAP_CENTS` | Set explicit positive integer (e.g. `5000` = $50/day) | Hard project-wide UTC-daily hosted AI spend ceiling (`503 PROJECT_SPEND_CAP_REACHED`). |
| `PROJECT_TOTAL_SPEND_CAP_CENTS` | Optional positive integer | Cumulative lifetime hosted AI spend ceiling. |
| `GLOBAL_AI_KILL_SWITCH` | **`false`** (set `true` for emergency halt) | Immediately halts all platform-funded hosted AI and free starter turns (`503`). |
| `MANAGED_PROVISIONING_ENABLED` | **`false`** (strict opt-in) | Keeps VibeCloud/Eliza platform-managed backend provisioning closed (`403 FEATURE_DISABLED_PENDING_APPROVAL`). |
| `ALLOW_BYOK_INFERENCE` | **`false`** (strict opt-in) | Keeps multi-provider paid BYOK disabled (`403 BYOK_DISABLED`) unless intentionally enabled for Scale tier. |
| `GOOGLE_CONTEXT_ENABLED` | **`false`** (strict opt-in) | Hides "Connect Gmail & Calendar" and refuses the request (`403 GOOGLE_CONTEXT_DISABLED`) until Google approves the `gmail.readonly` and `calendar.readonly` scopes. |
| `FREE_OPENROUTER_BYOK` | Active when `ALLOW_DEMO_MODE=false` + `MASTER_ENCRYPTION_KEY` set | Set `false` to explicitly disable user-supplied `openrouter/free` BYOK. |
| `FREE_PLATFORM_STARTER_ENABLED` | Active when `OPENROUTER_API_KEY` set | Set `false` to pause `$0` `openrouter/free` starter turns without impacting paid users. |
| `FREE_PLATFORM_STARTER_TURNS_PER_USER` / `FREE_PLATFORM_STARTER_DAILY_CAP` | `3` / `800` | Per-user and global daily caps on `$0` starter turns. |
| `FREE_DAILY_TURN_CAP` / `MAX_GLOBAL_CONCURRENT_STREAMS` / `MAX_DO_STORAGE_BYTES` | `20` / `20` / `268435456` (256 MiB) | Free BYOK daily turn limit, global SSE stream cap, and Durable Object SQLite storage circuit breaker. |
| `VIBECLOUD_API_URL` | Unset (local default `http://127.0.0.1:4326`) | Optional VibeCloud control plane origin when managed provisioning is enabled. |

---

## 3. Verification Gates: Offline / Dry-Run vs. Live Deploy

### Gate 1 — 100% Offline Local Gate (Zero Cloud Calls, Safe in CI & Local)

Run with Node 26+ and pnpm 10+:

```bash
pnpm gen
pnpm exec spec tasks build
pnpm exec spec tasks typecheck
pnpm exec spec tasks test
pnpm test:browser
pnpm test:deploy                               # Offline local Cloudflare workerd check only
pnpm lint
pnpm check
pnpm exec vibestack qa run --all --no-cache
pnpm cli predeploy-check                       # Offline repo, env parity, git hygiene & Vivari check
```

Confirm `.env` is untracked and no secrets or local machine paths exist in tracked files:

```bash
test -z "$(git ls-files .env .env.local .dev.vars)"
git status -sb
```

### Gate 2 — Offline Candidate Production Env Audit (Zero Live Stripe / Cloudflare Calls)

Audit a candidate production env file without printing any secret values or touching external APIs:

```bash
pnpm cli predeploy-check --env-file /path/to/candidate.env --strict
pnpm cli setup-stripe --dry-run --env-file /path/to/candidate.env
```

### Gate 3 — Manual Live Operator Gates (Explicit Human Execution Only)

Only after Gates 1 and 2 pass cleanly:

1. **Create or update the Stripe products and prices.** This also corrects old product texts:
   ```bash
   pnpm cli setup-stripe
   ```
   Then check these settings in the Stripe dashboard:
   - **Webhook endpoint** `https://<APP_DOMAIN>/api/billing/webhooks/stripe` sends `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated` and `charge.dispute.closed`.
   - **Customer portal**: updating the card and cancelling at the end of the month are on, switching plans is off (the app changes plans itself and shows the amount first).
   - **Checkout**: limit customers to one subscription is on, local currencies are switched off by the app itself on every payment page, because it counts US dollars only.
   - **Failed payments**: after the last retry the subscription is cancelled.
   - **Existing customers**: nobody has two running subscriptions, and nobody with a lost dispute still has one.
   Notes for the owner (a second plan, a payment that needs a refund, a stopped collection) are in the `ownerNotes` of the webhook answers in Stripe and in the `audit_events` table.
2. **Verify live API credentials (OpenRouter, Stripe, Cloudflare):**
   ```bash
   pnpm cli doctor-cloud --strict --verify-live
   ```
3. **Inspect Alchemy v2 execution plan (no cloud mutations):**
   ```bash
   export APP_DOMAIN=vibecel.dev
   export APP_BASE_URL=https://vibecel.dev
   pnpm deploy:plan --stage prod                  # must say "1 to update", never "create"
   ```
4. **Deploy to Cloudflare Workers + SQLite Durable Object:**
   ```bash
   pnpm run deploy --stage prod
   ```
5. **Post-deploy edge & wildcard preview checks:**
   - Verify Cloudflare proxied DNS records (`AAAA 100::`) and Worker Routes for `preview.<APP_DOMAIN>/*` and `*.preview.<APP_DOMAIN>/*`.
   - Confirm `GET https://<APP_DOMAIN>/` returns `200` with `COOP: same-origin`, `COEP: require-corp`, `X-Frame-Options: DENY`.
   - Confirm `GET https://<APP_DOMAIN>/api/health` returns `allowDemoMode: false`, `managedProvisioningEnabled: false`, `stripeLive: true`.
   - Confirm `POST https://<APP_DOMAIN>/api/auth/demo` returns `403 DEMO_DISABLED`.
   - Confirm `GET https://preview.<APP_DOMAIN>/sw.js` returns `200` with `COEP: credentialless`, `Service-Worker-Allowed: /`, and `GET https://preview.<APP_DOMAIN>/api/health` returns `404`.

---

## 4. Emergency Circuit Breakers & Rollback

- **Immediate AI Spend Halt:** Set `GLOBAL_AI_KILL_SWITCH=true` and redeploy (`pnpm run deploy`) — all paid and free starter inference endpoints immediately return `503 PROJECT_SPEND_CAP_REACHED` before any upstream LLM request.
- **Pause Free Starter Only:** Set `FREE_PLATFORM_STARTER_ENABLED=false` and redeploy — paid Pro/Scale subscriptions and user-owned Puter/BYOK remain unaffected.
- **Tighten Daily Cap:** Lower `PROJECT_DAILY_SPEND_CAP_CENTS` (e.g. `1000` for $10/day) and redeploy.
- **Code Rollback:** Check out the last known-good commit on `main`, rebuild (`pnpm --filter @repo/app build`), run `pnpm test:deploy`, and redeploy via `pnpm run deploy`.
