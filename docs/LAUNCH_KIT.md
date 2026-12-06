# vibecel Launch Kit

## 1. X Launch Post (pair with `vibecel-16x9.mp4`)

Built **vibecel** — a browser-native full-stack builder powered by Vivari WASM, frontier cloud models, and Cloudflare Workers.

What actually works today:
- Chat-first home that morphs straight into a live browser sandbox (no local containers, no IDE clutter)
- Optional read-only Gmail/Calendar context that suggests concrete apps from your recurring workflows (zero raw emails stored, 1-click revoke)
- Fixed two real Vivari runtime bugs along the way: Next.js App Router `Request` stream body corruption (`[object Object]`) and blank preview iframes staying wedged after startup crash repair
- Margin-safe Stripe subscriptions + rollover credit top-ups, plus Supabase + Vercel deploy straight from the studio

Demo video attached (`vibecel-16x9.mp4`). DM or reply if you want one of the first 100 beta seats.

---

## 2. Short iMessage for Shaw (pair with `vibecloud-16x9.mp4`)

Hey Shaw — took your VibeCloud specs + 72-shot prototype and built out a full working v1 implementation (React 19 + Cloudflare Worker/DO + R2 Turborepo remote cache v8 + dollars-only billing wrapping your generated `gen/*.ts` state machines). Kept `spec/`, `prototype/`, and all 7,936 proofs 100% untouched. Attached a quick 16:9 walkthrough (`vibecloud-16x9.mp4`) — it's pushed to our private repo (`NubsCarson/vibecloud-v1-private`) whenever you want a look or invite.

---

## 3. Production `.env` Checklist (4 Core Keys + Automated Stripe Setup)

Ensure root `.env` has permissions `0600` (gitignored) and populate the 4 required keys:

1. **`MASTER_ENCRYPTION_KEY`** — 32+ random characters (e.g. `openssl rand -hex 32`) for AES-256-GCM + HKDF encryption of stored OAuth and cloud tokens.
2. **`OPENROUTER_API_KEY`** — single key powering `fast`, `frontier_code`, and `reasoning` cloud model lanes with exact USD cost tracking.
3. **`STRIPE_SECRET_KEY`** — from `https://dashboard.stripe.com/test/apikeys` (or live keys when launching paid plans), plus `STRIPE_WEBHOOK_SECRET` from your webhook endpoint (`/api/billing/webhooks/stripe`).
4. **`CLOUDFLARE_API_TOKEN`** (+ `CLOUDFLARE_ACCOUNT_ID`, or `wrangler login`) — for Cloudflare Workers + Durable Object SQLite deployment via Alchemy.

### Provision Stripe Products/Prices, Verify Live Keys & Deploy

```bash
# 1. Preview the 4 Stripe products & prices without mutating anything
pnpm cli setup-stripe --dry-run

# 2. Idempotently create/reuse Pro ($20/mo), Scale ($60/mo), and $10 / $25 / $100 wallet top-ups
#    and write STRIPE_PRICE_* into .env (0600 perms, never prints STRIPE_SECRET_KEY)
pnpm cli setup-stripe

# 3. Verify Vivari assets, env readiness, and probe configured OpenRouter/Stripe/Cloudflare tokens live
pnpm cli doctor-cloud --verify-live

# 4. Dry-run Cloudflare Alchemy plan, then deploy
pnpm run deploy:plan
pnpm run deploy
```

---

## 4. Google OAuth 100-Founder Beta Setup (Zero CASA Delay)

Google allows up to **100 test users** immediately in **Testing** publishing status without waiting for a CASA Tier 2 security assessment on restricted scopes (`gmail.readonly`, `calendar.readonly`):

1. Open **Google Cloud Console → APIs & Services → OAuth consent screen**.
2. Choose **External**, keep Publishing status set to **Testing**, and set app name (`vibecel`), support email, and developer contact email.
3. Under **Scopes**, add:
   - `openid`, `email`, `profile` (requested on initial sign-in)
   - `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/calendar.readonly` (requested incrementally ONLY when a user clicks **Connect Gmail & Calendar**).
4. Under **Test users**, add up to 100 beta founder Gmail addresses.
5. Under **APIs & Services → Credentials → Create OAuth client ID (Web application)**:
   - **Authorized JavaScript origins**: `https://<your-prod-domain>` (and `http://localhost:5173` for local dev)
   - **Authorized redirect URIs**: `https://<your-prod-domain>/api/auth/google/callback` (and `http://localhost:5173/api/auth/google/callback`)
6. Copy `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` into `.env`, run `pnpm cli doctor-cloud --verify-live`, and redeploy.
7. When scaling past 100 founders, submit for Google OAuth app verification + CASA Tier 2 using the app's incremental opt-in transparency flow, zero raw-email storage, and 1-click revoke endpoint (`DELETE /api/context/revoke`).
