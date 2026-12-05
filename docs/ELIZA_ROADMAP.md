# ElizaOS Runtime & Eliza Cloud Integration Roadmap

This document specifies how **Vivari Cloud** (`bolt-vivari-cloud`) graduates smoothly from its **Day-1 Hosted SaaS stack** (OpenRouter + direct Anthropic/OpenAI/Gemini frontier gateway + Supabase & Vercel cloud integrations) to **Phase 2A (`elizaOS/eliza` agent runtime)** and **Phase 2B (Eliza Cloud native managed infrastructure)** with **zero rewrite** of the Chat-First UI, Browser Builder Studio (`@repo/vivari-studio`), Stripe billing engine (`@repo/billing`), or SQLite/D1 data model (`@repo/db`).

---

## 1. Day-1 Pluggable Architecture Seams (`@repo/contracts`)

All runtime intelligence and cloud deployment calls flow strictly through two interfaces defined in `packages/contracts/src/` and persisted per workspace (`workspaces.runtime_adapter` and `workspaces.cloud_adapter`):

### 1.1 `AgentRuntimeAdapter` (`packages/contracts/src/agent-runtime.ts`)

| Capability | Day 1 (`PlatformGatewayAdapter` / `MockDemoRuntimeAdapter`) | Phase 2A (`ElizaOSRuntimeAdapter`) |
| --- | --- | --- |
| `streamTurn(input)` | Tiered cloud routing (`fast`, `frontier_code`, `reasoning`) via OpenRouter + direct Anthropic/OpenAI/Gemini + optional BYOK; emits `intent`, `text_delta`, `file_op`, `shell_op`, `usage` (`exactCostMicroUsd`), `done`. | Runs an `@elizaos/core` `AgentRuntime` bound to the workspace's Eliza `Room` & user `Entity`, streaming the exact same `AgentStreamEvent` protocol. |
| `extractContextProfile(input)` | Ephemeral in-memory Gmail/Calendar extraction on `fast` lane; zero raw email storage. | Feeds scrubbed signals into a dedicated `ContextProfileProvider` + vector `Memory` store with user-controlled namespace erasure. |
| `planRepair(input)` | Bounded auto-repair (max 3 attempts) from Vivari preview/terminal trace + relevant files. | Eliza repair `Action` enriched with historical project failure memories across turns. |

Extended Phase 2A contract already locked in `@repo/contracts`:

```ts
export interface ElizaOSRuntimeAdapterContract extends AgentRuntimeAdapter {
  readonly id: "eliza_os";
  resolveRoom(userId: string, workspaceId: string): Promise<ElizaOSRoomMapping>;
  syncPersonalContext(userId: string, profile: PersonalContextProfile): Promise<void>;
}
```

### 1.2 `ManagedCloudAdapter` (`packages/contracts/src/managed-cloud.ts`)

| Capability | Day 1 (`SupabaseVercelAdapter` / `DemoCloudAdapter`) | Phase 2B (`ElizaCloudAdapter`) |
| --- | --- | --- |
| `listDatabases` / `provisionDatabase` / `bindDatabase` | Supabase Management API v1; injects `VITE_SUPABASE_URL` & `VITE_SUPABASE_ANON_KEY` into Vivari `.env.local`. | Provisions managed per-user Postgres + `pgvector` databases under the user's Eliza Cloud project; injects managed DB & agent endpoint env vars automatically. |
| `applyMigrations` | User-confirmed SQL migration execution with SHA-256 hash tracking. | Transactional Postgres + `pgvector` schema migration runner with automatic rollback snapshots. |
| `deployWorkspace` / `streamDeploymentStatus` | Vercel v13 REST API snapshot deployment with framework detection & SSE build logs. | Unified deployment of both the generated web app AND its backing hosted Eliza agent container + secrets vault, streaming identical `DeploymentEvent` SSE frames. |
| `provisionHostedAgent` (optional on Day 1, required on `ElizaCloudAdapterContract`) | Not required on Day 1. | Provisions an always-on hosted ElizaOS agent (`characterJson` + encrypted secrets) linked directly to the deployed web app. |

---

## 2. Phase 2A — `elizaOS/eliza` Runtime Plug-In (`packages/adapter-elizaos`)

### Architecture Mapping
1. **Identity & Rooms (`resolveRoom`)**:
   - Deterministic 1:1 mapping from `(userId, workspaceId)` → `{ entityId, roomId }` inside `ElizaOSRuntimeAdapter`.
   - Switching `workspaces.runtime_adapter = "eliza_os"` opts an individual workspace (or Pro/Scale beta cohort) into ElizaOS with zero schema migrations.
2. **Memory & Personal Context (`ContextProfileProvider`)**:
   - Registers a custom Eliza `Provider` exposing the user's structured `PersonalContextProfile` (role, recurring workflows, detected tools, upcoming milestones) and workspace file summary into every turn's prompt composition.
   - Respects the exact same **1-click Revoke & Purge** invariant proved in `spec/contextConsent.md`: revoking deletes the user's `memoryNamespace` in ElizaOS alongside `oauth_tokens` and `context_profiles`.
3. **Vivari Builder Actions (`plugin-vivari-builder`)**:
   - Wraps Vivari's file ops, shell execution, preview checks, and cloud deploys as first-class Eliza `Action`s (`WRITE_WORKSPACE_FILE`, `PATCH_WORKSPACE_FILE`, `RUN_VIVARI_SHELL`, `CHECK_VIVARI_PREVIEW`, `DEPLOY_WORKSPACE`).
   - Bridges Eliza action streams directly into `AgentStreamEvent` (`file_op`, `shell_op`, `repair_plan`, `usage`) so the Browser Builder Studio (`apps/app`) and `POST /api/workspaces/:id/chat` SSE endpoint remain unchanged.
4. **Autonomous Background Workflows (Scale Tier)**:
   - Enables user-approved Eliza `Task` workers (e.g., weekly invoice tracker reconciliation, proactive dependency/runtime error watchdogs) gated by explicit per-task credit caps in `@repo/billing`.

### Rollout Plan (Phase 2A)
- **Step 1**: Implement `packages/adapter-elizaos` against `ElizaOSRuntimeAdapterContract`, using our existing `PlatformGatewayAdapter` model providers as Eliza's model handler so OpenRouter/Anthropic/OpenAI/Gemini cost accounting remains exact.
- **Step 2**: Dual-run shadow evaluation comparing build success rate, repair convergence (<= 3 attempts), and credit cost per workspace against `PlatformGatewayAdapter`.
- **Step 3**: Expose per-workspace runtime toggle in Studio settings (`Platform Gateway` vs `ElizaOS Persistent Agent`) for Scale & opted-in Pro accounts.

---

## 3. Phase 2B — Eliza Cloud Managed Infrastructure (`packages/adapter-elizacloud`)

### Capabilities
1. **Managed Per-User Databases (`Postgres + pgvector`)**:
   - Eliminates external Supabase PAT setup for non-technical users: clicking **"Provision Database"** in the Studio Cloud tab calls `ElizaCloudAdapter.provisionDatabase()`, immediately returning scoped connection credentials and syncing `.env.local` in Vivari.
2. **Hosted Autonomous Agents (`provisionHostedAgent`)**:
   - Generated apps can bundle an `agent/character.json` alongside their React/Next.js UI. One-click deploy provisions both the frontend/API and a managed ElizaOS runtime container with encrypted per-workspace secrets (`cloud_connections` / Eliza Cloud vault).
3. **Unified Stripe Monetization & Margin Protection**:
   - Every Eliza Cloud inference call, hosted agent heartbeat, and managed DB compute burst meters into the exact same `credit_holds` -> `credit_ledger` pipeline verified by `spec/billingQuota.md`.
   - Monthly allowance debits first, non-expiring Stripe Top-Up packs roll over second, and exact upstream USD micro-costs (`cost_microusd`) enforce our configurable gross-margin multiplier (`DEFAULT_MARGIN_MULTIPLIER = 2.0`).
4. **Zero Vendor Lock-In**:
   - `SupabaseVercelAdapter` remains a permanent first-class option alongside `ElizaCloudAdapter`, letting teams export ZIP snapshots or deploy to their own Supabase + Vercel accounts at any time.

---

## 4. Verification & Contract Checklist for Phase 2 PRs

- [ ] `ElizaOSRuntimeAdapter` passes shared `AgentRuntimeAdapter` conformance test suite (streaming events, abort cleanup, exact `exactCostMicroUsd`, bounded repair <= 3 attempts).
- [ ] `ElizaOSRuntimeAdapter` honors `spec/contextConsent.md` purge invariant (deleting `memoryNamespace` on `DELETE /api/context/revoke`).
- [ ] `ElizaCloudAdapter` replaces `ElizaCloudAdapterStub` in `packages/cloud-integrations` (or mounts as `packages/adapter-elizacloud`) and passes `ManagedCloudAdapter` contract + SSE status tests.
- [ ] All Eliza Cloud usage routes through `BillingService.reserveHold` / `settleHold` / `releaseHold` with zero bypass paths.
