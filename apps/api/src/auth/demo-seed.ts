import { randomUUID } from "node:crypto";
import {
  TIER_DEFINITIONS,
  type BuildSuggestionDraft,
  type PersonalContextProfile,
  type SubscriptionTier,
  type UserProfile,
} from "@repo/contracts";
import type { DbRepositories, DbStore } from "@repo/db";

export const DEMO_USER_ID = "usr_demo_maya_lin";
export const DEMO_USER_EMAIL = "maya.lin@northstarstudio.demo";
export const DEMO_USER_NAME = "Maya Lin";
export const DEMO_SANDBOX_NAME = "Maya Lin (Sandbox)";
export const DEMO_SANDBOX_DOMAIN = "sandbox.vibecel.dev";

export interface SeedDemoAccountOptions {
  readonly id?: string;
  readonly email?: string;
  readonly name?: string;
  readonly isolated?: boolean;
}

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export const DEMO_FALLBACK_PROFILE: PersonalContextProfile = {
  role: "Product Studio Founder",
  industry: "Design & Engineering Consulting",
  summary:
    "Leads a 6-person product studio managing client retainers, weekly Friday invoice reconciliations, design review approvals, and a Q2 SaaS launch.",
  recurringWorkflows: [
    {
      id: "wf_invoices",
      label: "Weekly Friday invoice reconciliation",
      cadence: "Every Friday 2pm",
      painPoint: "Manually copying contractor hours from emails into Google Sheets and chasing overdue retainers",
      toolsInvolved: ["Gmail", "Google Sheets", "Stripe"],
    },
    {
      id: "wf_client_approvals",
      label: "Client sprint review & sign-off portal",
      cadence: "Bi-weekly Tuesdays",
      painPoint: "Feedback scattered across 15 email threads and calendar invites before milestone sign-off",
      toolsInvolved: ["Gmail", "Google Calendar", "Figma"],
    },
    {
      id: "wf_launch_tracker",
      label: "Q2 Beta launch readiness checklist",
      cadence: "Daily standups",
      painPoint: "Tracking QA blockers, beta waitlist invites, and stakeholder demos in static docs",
      toolsInvolved: ["Google Calendar", "Linear", "Notion"],
    },
  ],
  toolsUsed: ["Gmail", "Google Calendar", "Google Sheets", "Stripe", "Figma", "Notion"],
  upcomingMilestones: [
    {
      id: "ms_retainer_close",
      title: "April Client Retainer Billing Close",
      dateIso: "2026-12-11",
      category: "Finance",
    },
    {
      id: "ms_studio_demo",
      title: "Northstar Client Q2 Launch Showcase",
      dateIso: "2026-12-18",
      category: "Launch",
    },
  ],
  focusAreas: ["Client Operations", "Billing Automation", "Launch Readiness"],
};

export const DEMO_FALLBACK_SUGGESTIONS: readonly BuildSuggestionDraft[] = [
  {
    title: "Friday Retainer & Invoice Cockpit",
    summary:
      "Replace manual Friday spreadsheets with an interactive client retainer tracker, contractor hour rollups, overdue reminders, and 1-click invoice status board.",
    signalLabel: "Weekly Friday invoice sheet",
    stackBadge: "React + Vite + Supabase",
    estimatedCredits: 28,
    seedPrompt:
      "Build a sleek Friday Retainer & Invoice Cockpit for a product studio with client retainer cards, weekly contractor hour logging, overdue status badges, CSV export, and an interactive invoice preview drawer.",
    rank: 1,
  },
  {
    title: "Client Sprint Approval Portal",
    summary:
      "Consolidate bi-weekly client review feedback into one calm approval hub with milestone sign-off buttons, revision history, and calendar sync dates.",
    signalLabel: "Bi-weekly client sprint reviews",
    stackBadge: "React + Tailwind + Vercel",
    estimatedCredits: 24,
    seedPrompt:
      "Build a Client Sprint Approval Portal where studio clients review deliverables, leave structured comments, filter by milestone status, and click Approve Milestone with an instant audit log.",
    rank: 2,
  },
  {
    title: "Q2 Launch Readiness Command Center",
    summary:
      "Live launch checklist connecting QA sign-offs, beta waitlist cohorts, and showcase demo run-of-show timers ahead of Dec 18.",
    signalLabel: "Dec 18 Q2 Launch Showcase",
    stackBadge: "React + Vite + Live Charts",
    estimatedCredits: 22,
    seedPrompt:
      "Build a Q2 Launch Readiness Command Center featuring countdown metrics, filterable QA checklist by owner, beta waitlist cohort invites, and a live showcase demo agenda.",
    rank: 3,
  },
  {
    title: "Studio Capacity & Booking Planner",
    summary:
      "Visualize 6-person team allocation across active client engagements and forecast open availability from recurring calendar blocks.",
    signalLabel: "12 recurring client syncs",
    stackBadge: "React + Interactive Grid",
    estimatedCredits: 26,
    seedPrompt:
      "Build a Studio Capacity & Booking Planner showing weekly team utilization across active retainers, drag-free quick allocation sliders, overload alerts, and next-month availability forecast.",
    rank: 4,
  },
];

export function renderInitialsAvatarSvg(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "U";
  const escaped = letters.replace(/[^A-Z0-9]/g, "") || "U";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="48" fill="#18181b"/><text x="48" y="57" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="34" font-weight="600" fill="#fafafa">${escaped}</text></svg>`;
}

export const DEMO_SANDBOX_FREE_CREDITS = 150;

export function ensureInitialUserBilling(
  db: DbStore,
  userId: string,
  tier: SubscriptionTier = "free",
  now = Date.now(),
  options: { readonly isDemo?: boolean } = {},
): void {
  const plan = TIER_DEFINITIONS[tier];
  const initialCredits =
    options.isDemo && tier === "free" ? DEMO_SANDBOX_FREE_CREDITS : plan.monthlyCredits;
  db.transaction(() => {
    const existingSub = db.queryOne<{ readonly id: string }>(
      "SELECT id FROM subscriptions WHERE user_id = ?",
      [userId],
    );
    if (!existingSub) {
      db.execute(
        `INSERT INTO subscriptions (
          id, user_id, tier, status, stripe_customer_id, stripe_subscription_id, seat_count, period_start, period_end, cancel_at_period_end
        ) VALUES (?, ?, ?, 'active', NULL, NULL, 1, ?, ?, 0)`,
        [`sub_${randomUUID()}`, userId, tier, now, now + MONTH_MS],
      );
    }
    const existingBal = db.queryOne<{ readonly user_id: string }>(
      "SELECT user_id FROM credit_balances WHERE user_id = ?",
      [userId],
    );
    if (!existingBal) {
      db.execute(
        `INSERT INTO credit_balances (
          user_id, monthly_allowance, monthly_used, topup_remaining, reset_at, updated_at
        ) VALUES (?, ?, 0, 0, ?, ?)`,
        [userId, initialCredits, now + MONTH_MS, now],
      );
      if (initialCredits > 0) {
        db.execute(
          `INSERT OR IGNORE INTO credit_ledger (
            id, user_id, workspace_id, entry_type, credits_delta, bucket, provider, model_id, cost_microusd, idempotency_key, created_at
          ) VALUES (?, ?, NULL, 'monthly_grant', ?, 'monthly', NULL, NULL, 0, ?, ?)`,
          [`led_${randomUUID()}`, userId, initialCredits, `initial_grant_${userId}`, now],
        );
      }
    }
  });
}

export function seedDemoAccount(
  db: DbStore,
  repos: DbRepositories,
  tier: SubscriptionTier = "free",
  options: SeedDemoAccountOptions = {},
): UserProfile {
  const now = Date.now();
  const suffix = options.isolated ? randomUUID().replace(/-/g, "").slice(0, 12) : null;
  const userId = options.id ?? (suffix ? `usr_demo_${suffix}` : DEMO_USER_ID);
  const email = options.email ?? (suffix ? `demo_${suffix}@${DEMO_SANDBOX_DOMAIN}` : DEMO_USER_EMAIL);
  const name = options.name ?? (suffix ? DEMO_SANDBOX_NAME : DEMO_USER_NAME);
  const user = repos.users.upsertDemoUser({
    id: userId,
    email,
    name,
    avatarUrl: "/api/auth/avatar",
  });
  ensureInitialUserBilling(db, user.id, tier, now, { isDemo: true });
  if (!repos.contextProfiles.getByUserId(user.id)) {
    const profile = repos.contextProfiles.upsert({
      userId: user.id,
      sourceMode: "demo_seed",
      profile: DEMO_FALLBACK_PROFILE,
      sourceStats: {
        emailsAnalyzed: 18,
        calendarEventsAnalyzed: 12,
        lastWindowDays: 30,
        syncedAt: now,
      },
    });
    repos.buildSuggestions.replaceForUser(user.id, profile.id, DEMO_FALLBACK_SUGGESTIONS);
  }
  return user;
}
