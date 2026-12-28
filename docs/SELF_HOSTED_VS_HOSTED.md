# Self-Hosted vs. Hosted (`vibecel.dev`)

`<vibecel/>` is open-source software licensed under the [MIT License](../LICENSE). You can run the full studio locally with your own keys and zero billing infrastructure, or operate a hosted multi-tenant deployment such as [vibecel.dev](https://vibecel.dev) with Stripe subscriptions, rollover credit wallets, and defense-in-depth spend protection.

---

## Comparison at a Glance

| Capability | Self-Hosted (Local / Private) | Hosted (`vibecel.dev`) |
| --- | --- | --- |
| **License** | MIT (`LICENSE`) | MIT source deployed as a managed service |
| **Database** | Local Node 26 `node:sqlite` (`.cache/bolt-vivari.sqlite`) | Cloudflare Workers + SQLite Durable Object (`BoltCloudStateDO`) |
| **Browser Studio** | Full Vivari (`@vivari/core@1.3.11`) sandbox, preview bridge, CodeMirror 6, xterm.js, ZIP export | Same in-browser Vivari sandbox + wildcard isolated preview origin (`*.preview.<domain>`) |
| **AI Inference** | Zero-key demo sandbox, BYOK (OpenRouter / Anthropic / OpenAI / Gemini), Puter.js client AI, or loopback Eliza v4 pilot | Free lane (daily `$0` `openrouter/free` starter + Puter.js + user-owned OpenRouter key) and Stripe-funded Pro/Scale frontier lanes |
| **Stripe Keys Required** | **None** — runs cleanly with zero Stripe configuration | Required (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and price IDs) |
| **Deploy / Cloud Adapters** | Open adapters included: GitHub, Vercel, Supabase, VibeCloud bridge, and Eliza stubs | User-owned GitHub/Vercel/Supabase deploy + ZIP export; `MANAGED_PROVISIONING_ENABLED=false` by default |
| **Demo Mode** | Enabled by default (`ALLOW_DEMO_MODE=true`) for instant local exploration | Disabled in production (`ALLOW_DEMO_MODE=false`) |

---

## Self-Hosted Mode (MIT / Zero Stripe Required)

Self-hosting gives you the entire `<vibecel/>` app, API server, Vivari in-browser runtime, and pluggable runtime/cloud adapters under the MIT license:

1. **Zero-key local startup**:
   - Run `pnpm install && pnpm cli prepare-vivari && pnpm dev`.
   - Uses local Node 26 `node:sqlite` storage (`.cache/bolt-vivari.sqlite`) with **no Stripe keys, no Cloudflare account, and no cloud OAuth setup required**.
   - Local sandbox demo mode lets you test the studio, preview crash recovery, snapshots, and UI flows immediately.
2. **Bring Your Own Keys (BYOK) & Direct Providers**:
   - Configure `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` in `.env` (or enable `ALLOW_BYOK_INFERENCE=true` with a 32+ char `MASTER_ENCRYPTION_KEY` for encrypted user-supplied keys).
   - Or use Puter.js client-side AI in the browser or the local loopback Eliza v4 runtime pilot (`ELIZA_AGENT_URL` + `ELIZA_AGENT_TOKEN`).
3. **Open Adapters & Export**:
   - Every workspace exports cleanly as a standard ZIP archive.
   - Pluggable `AgentRuntimeAdapter` (`packages/contracts`) and `ManagedCloudAdapter` (`packages/cloud-integrations`) support GitHub push, Vercel deploys, Supabase project/migration management, and VibeCloud bridge integration without vendor lock-in.

---

## Hosted Mode (`vibecel.dev`)

The public hosted deployment operates on Cloudflare Workers + `BoltCloudStateDO` with unified dollars-only Stripe billing and strict spend-isolation rails.

### Plans & Rollover Top-Ups

- **Free Lane**:
  - In-browser Vivari studio, ZIP export, and user-owned GitHub/Vercel/Supabase deploy.
  - Daily `$0` `openrouter/free` starter turns (bounded per-user and global daily caps), Puter.js client-side AI, or user-owned OpenRouter keys pinned exclusively to `openrouter/free`.
- **Pro — `$20/mo`**: `$20.00` of hosted AI credit every month across Fast and Frontier Code lanes, image attachments, and saved project quotas.
- **Scale — `$60/mo`**: `$60.00` of hosted AI credit every month, Reasoning lane access, higher workspace quotas, and Scale BYOK eligibility (when `ALLOW_BYOK_INFERENCE=true`).
- **Rollover Top-Up Packs — `$10` / `$25` / `$100`**: Prepaid rollover wallet credits (`STRIPE_PRICE_TOPUP_1000`, `STRIPE_PRICE_TOPUP_2500`, `STRIPE_PRICE_TOPUP_10000`) that give their full price as credit, never expire, and keep working when a plan ends.
- **One Plan per Customer**: Moving to Scale charges the rest of the month after showing the amount. Moving to Pro starts when the paid month ends. The rules are in [spec/billingPlans.md](../spec/billingPlans.md).
- **Transparent Metering**: Atomic worst-case credit holds at admission, settled on actual provider cost plus the floor-cent markup (`MARKUP_PERCENT = 20%`), with optional per-user hard monthly spend caps.

### Hosted Cost-Safety Rails

Production deployments enforce layered controls before any upstream paid model request is dispatched:

| Environment Variable | Production Default / Role |
| --- | --- |
| `ENFORCE_NET_INFLOW_POOL` | **Default `true`** (enforced automatically in production deploys unless explicitly `false`). Each customer's hosted AI cost cannot exceed what that customer paid, net of the highest Stripe fee. A refund or dispute of one customer never blocks another. |
| `PROJECT_DAILY_SPEND_CAP_CENTS` | Hard project-wide daily ceiling (in USD cents) on hosted AI spend. Requests above the cap are rejected (`503 PROJECT_SPEND_CAP_REACHED`) before upstream dispatch. (Optional `PROJECT_TOTAL_SPEND_CAP_CENTS` caps cumulative lifetime spend.) |
| `GLOBAL_AI_KILL_SWITCH` | Emergency circuit breaker (`true` / `false`, default `false`). Immediately halts all platform-funded hosted AI and starter turns across the deployment (`503`). |
| `ALLOW_DEMO_MODE=false` | Enforced automatically for production deploys in `alchemy.run.ts` and `NODE_ENV=production`. Rejects `/api/auth/demo` (`403`) and revokes/clears any stale demo session cookies. |
| `ALLOW_BYOK_INFERENCE=false` | Strict opt-in (`false` by default). Keeps multi-provider paid Scale BYOK closed unless explicitly enabled. (`FREE_OPENROUTER_BYOK` separately controls the free-tier `openrouter/free` user-key path.) |
| `MANAGED_PROVISIONING_ENABLED=false` | Enforced automatically unless explicitly opted in (`true`). Keeps platform-managed backend provisioning routes (`/api/cloud/vibecloud/deploy`, `/api/cloud/vibecloud/backend/provision`, `/api/cloud/eliza/provision`) closed while allowing user-owned GitHub/Vercel/Supabase connections and ZIP export. |
| `FREE_PLATFORM_STARTER_*` | `FREE_PLATFORM_STARTER_ENABLED` (default `true` when `OPENROUTER_API_KEY` is set; set `false` to pause), `FREE_PLATFORM_STARTER_TURNS_PER_USER` (default `3`), and `FREE_PLATFORM_STARTER_DAILY_CAP` (default `800`) bound zero-cost starter turns. |
| `FREE_DAILY_TURN_CAP` / `MAX_GLOBAL_CONCURRENT_STREAMS` / `MAX_DO_STORAGE_BYTES` | Bound free BYOK daily turns (default `20`), global concurrent SSE streams (default `20`), and Durable Object SQLite storage (default `256 MiB`). |

See [docs/RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) for the complete pre-deploy checklist, offline `pnpm cli predeploy-check` audit, and dry-run vs. live deploy gates.

Additional runtime guards in hosted mode include per-turn worst-case wire quoting & `max_tokens` clamping, `ZERO_WIRE_MAX_PRICE` on free OpenRouter routes, per-tier and global concurrent SSE stream caps, Durable Object SQLite storage quotas (`MAX_DO_STORAGE_BYTES`), and strict request body caps.

### Important Operational Caveats

- **Cloudflare Spend-Limit Lag & Exclusions**: Even when users run free browser-studio builds (via their own OpenRouter key or Puter.js), serving static assets, running Workers, and storing workspaces in Durable Objects can still incur Cloudflare usage charges. Workers and Durable Objects use separate account-wide spending limits; usage reporting can lag, and those limits exclude stored data and the Workers Paid base subscription fee. See [Cloudflare spending limits](https://developers.cloudflare.com/billing/manage/spend-management/).
- **Stripe Dispute & Chargeback Reversals**: Stripe can reverse a settled charge and debit a dispute fee *after* a customer has already consumed hosted AI tokens; upstream LLM provider charges already incurred remain payable by the operator. While `ENFORCE_NET_INFLOW_POOL`, atomic holds, and dispute account freezing halt *new* requests based on funds and usage known at admission, they cannot retroactively claw back already-dispatched provider spend. See [Stripe dispute lifecycle](https://docs.stripe.com/disputes/how-disputes-work).
