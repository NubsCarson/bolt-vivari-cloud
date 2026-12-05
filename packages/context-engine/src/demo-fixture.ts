import type {
  BuildSuggestionDraft,
  EphemeralCalendarSignal,
  EphemeralContextSignals,
  EphemeralEmailSignal,
  PersonalContextProfile,
} from "@repo/contracts";
import { CONTEXT_SYNC_DEFAULT_WINDOW_DAYS } from "./google-collector.ts";

export const DEMO_MAYA_LIN_PERSONA = {
  name: "Maya Lin",
  title: "Product Studio Founder",
  studioName: "Kestrel Studio",
  email: "maya@kestrelstudio.demo",
} as const;

const DAY_MS = 86_400_000;

function isoOffset(baseMs: number, daysDelta: number, hourUtc = 16): string {
  const date = new Date(baseMs + daysDelta * DAY_MS);
  date.setUTCHours(hourUtc, 0, 0, 0);
  return date.toISOString();
}

export function createDemoMayaLinSignals(nowMs = Date.UTC(2026, 3, 24, 16, 0, 0)): EphemeralContextSignals {
  const emails: readonly EphemeralEmailSignal[] = [
    {
      subject: "Friday Retainer Reconciliation — Northstar AI (34/40h)",
      snippet: "Updated Linear hours export for this week; ready to issue Stripe retainer invoice #1042 before 4pm.",
      senderDomain: "northstar.ai",
      dateIso: isoOffset(nowMs, -1, 15),
      labels: ["INBOX", "IMPORTANT"],
    },
    {
      subject: "Harbor Health — April Retainer Hours Check",
      snippet: "Can you send the itemized hour breakdown for the intake drawer sprint before Friday billing closes?",
      senderDomain: "harborhealth.io",
      dateIso: isoOffset(nowMs, -1, 17),
      labels: ["INBOX", "IMPORTANT"],
    },
    {
      subject: "Stripe Invoice Draft Ready: Looma Labs Monthly Retainer",
      snippet: "Draft invoice for $8,000 is queued in Stripe. Confirm hours logged and approve automatic send.",
      senderDomain: "stripe.com",
      dateIso: isoOffset(nowMs, -2, 14),
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      subject: "Re: Weekly Friday Invoice Sheet — Vela Robotics",
      snippet: "Payment received for last cycle. Please keep Friday summary exports grouped by deliverable track.",
      senderDomain: "velarobotics.com",
      dateIso: isoOffset(nowMs, -8, 18),
      labels: ["INBOX"],
    },
    {
      subject: "Figma Comment: Onboarding Flow v3 — Spacing on Step 2",
      snippet: "VP Product left 4 comments across frames; can we consolidate final sign-off before Thursday critique?",
      senderDomain: "figma.com",
      dateIso: isoOffset(nowMs, -2, 19),
      labels: ["INBOX", "IMPORTANT"],
    },
    {
      subject: "Harbor Health Patient Intake Drawer — Contrast Feedback",
      snippet: "Clinical team requested higher badge contrast for WCAG AA and a cleaner way to track approved screens.",
      senderDomain: "harborhealth.io",
      dateIso: isoOffset(nowMs, -3, 16),
      labels: ["INBOX", "STARRED"],
    },
    {
      subject: "Looma Labs Pricing Tier Matrix — Approved for Eng Handoff",
      snippet: "Signed off on the final pricing matrix frame. Ready to move into Q2 implementation sprint.",
      senderDomain: "loomalabs.co",
      dateIso: isoOffset(nowMs, -4, 20),
      labels: ["INBOX"],
    },
    {
      subject: "Design Review Digest: 9 Unresolved Frame Threads",
      snippet: "Weekly digest of open stakeholder comments across Kestrel Studio client files in Figma.",
      senderDomain: "figma.com",
      dateIso: isoOffset(nowMs, -5, 13),
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      subject: "Monday Standup Agenda — Northstar AI Sprint 14",
      snippet: "Topics: API usage dashboard prototype, streaming state edge cases, and Q2 beta milestone dates.",
      senderDomain: "northstar.ai",
      dateIso: isoOffset(nowMs, -4, 14),
      labels: ["INBOX", "IMPORTANT"],
    },
    {
      subject: "Harbor Health Weekly Sprint Pulse & Blockers",
      snippet: "Devon pushed accessibility fixes to staging; waiting on clinical QA sign-off before Monday sync.",
      senderDomain: "harborhealth.io",
      dateIso: isoOffset(nowMs, -5, 17),
      labels: ["INBOX"],
    },
    {
      subject: "Looma Labs — Monday Client Sync Notes",
      snippet: "Priya needs final billing tier copy confirmed so engineering can lock Q2 release scope.",
      senderDomain: "loomalabs.co",
      dateIso: isoOffset(nowMs, -11, 15),
      labels: ["INBOX"],
    },
    {
      subject: "Linear Weekly Cycle Summary — Kestrel Studio",
      snippet: "18 issues completed across 3 client teams, 4 blockers flagged ahead of Monday standups.",
      senderDomain: "linear.app",
      dateIso: isoOffset(nowMs, -6, 12),
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      subject: "Northstar AI Q2 Beta Launch — Pre-Flight Checklist",
      snippet: "Need one place to track Supabase RLS migration verification, mobile QA, and Vercel domain cutover.",
      senderDomain: "northstar.ai",
      dateIso: isoOffset(nowMs, -3, 18),
      labels: ["INBOX", "STARRED"],
    },
    {
      subject: "Supabase Migration Staging Run Complete",
      snippet: "Schema migration 004 applied cleanly on staging; awaiting launch checklist sign-off before prod push.",
      senderDomain: "supabase.com",
      dateIso: isoOffset(nowMs, -4, 21),
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      subject: "Vercel Preview Deployment Ready — northstar-beta",
      snippet: "Preview build succeeded in 38s. Verify public env vars and custom domain binding for Q2 launch.",
      senderDomain: "vercel.com",
      dateIso: isoOffset(nowMs, -3, 22),
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      subject: "Notion Workspace Update: Q2 Deliverable Calendar",
      snippet: "Updated launch dates for Northstar AI beta, Harbor Health accessibility audit, and Looma pricing rollout.",
      senderDomain: "makenotion.com",
      dateIso: isoOffset(nowMs, -7, 16),
      labels: ["INBOX"],
    },
    {
      subject: "Quarterly Retainer Capacity Forecast — May",
      snippet: "Studio capacity at 88% across active retainers; flag overage hours early on Friday reviews.",
      senderDomain: "kestrelstudio.demo",
      dateIso: isoOffset(nowMs, -12, 15),
      labels: ["SENT", "IMPORTANT"],
    },
    {
      subject: "Client Handoff Playbook — QA & Launch Sign-Off",
      snippet: "Standardizing our pre-launch release gate across design critique, database migrations, and Vercel deploys.",
      senderDomain: "kestrelstudio.demo",
      dateIso: isoOffset(nowMs, -15, 19),
      labels: ["SENT"],
    },
  ];

  const calendarEvents: readonly EphemeralCalendarSignal[] = [
    {
      summary: "Friday Retainer Billing & Invoice Block",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=FR",
      startIso: isoOffset(nowMs, 0, 15),
      attendeeCount: 1,
      organizerDomain: "self",
    },
    {
      summary: "Monday Standup — Northstar AI",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=MO",
      startIso: isoOffset(nowMs, 3, 16),
      attendeeCount: 5,
      organizerDomain: "northstar.ai",
    },
    {
      summary: "Monday Standup — Harbor Health",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=MO",
      startIso: isoOffset(nowMs, 3, 17),
      attendeeCount: 4,
      organizerDomain: "harborhealth.io",
    },
    {
      summary: "Monday Sprint Sync — Looma Labs",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=MO",
      startIso: isoOffset(nowMs, 3, 18),
      attendeeCount: 4,
      organizerDomain: "loomalabs.co",
    },
    {
      summary: "Thursday Figma Design Critique",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=TH",
      startIso: isoOffset(nowMs, 6, 17),
      attendeeCount: 6,
      organizerDomain: "self",
    },
    {
      summary: "Northstar AI — Q2 Beta Launch Readiness Review",
      recurrence: null,
      startIso: isoOffset(nowMs, 10, 18),
      attendeeCount: 7,
      organizerDomain: "northstar.ai",
    },
    {
      summary: "Harbor Health Accessibility Sign-Off",
      recurrence: null,
      startIso: isoOffset(nowMs, 8, 16),
      attendeeCount: 4,
      organizerDomain: "harborhealth.io",
    },
    {
      summary: "Kestrel Studio Weekly Retainer Capacity Review",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=WE",
      startIso: isoOffset(nowMs, 5, 15),
      attendeeCount: 3,
      organizerDomain: "self",
    },
    {
      summary: "Looma Labs Pricing Matrix Eng Handoff",
      recurrence: null,
      startIso: isoOffset(nowMs, -3, 17),
      attendeeCount: 5,
      organizerDomain: "loomalabs.co",
    },
    {
      summary: "Supabase & Vercel Staging Dry Run",
      recurrence: null,
      startIso: isoOffset(nowMs, 12, 19),
      attendeeCount: 3,
      organizerDomain: "self",
    },
    {
      summary: "Monthly Retainer Renewal Check-In",
      recurrence: "RRULE:FREQ=MONTHLY",
      startIso: isoOffset(nowMs, 7, 15),
      attendeeCount: 2,
      organizerDomain: "self",
    },
    {
      summary: "Friday Retainer Billing & Invoice Block (Last Week)",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=FR",
      startIso: isoOffset(nowMs, -7, 15),
      attendeeCount: 1,
      organizerDomain: "self",
    },
  ];

  return {
    sourceMode: "demo_seed",
    windowDays: CONTEXT_SYNC_DEFAULT_WINDOW_DAYS,
    emails,
    calendarEvents,
  };
}

export const DEMO_MAYA_LIN_SIGNALS: EphemeralContextSignals = createDemoMayaLinSignals();

export const DEMO_MAYA_LIN_PROFILE: PersonalContextProfile = {
  role: "Product Studio Founder & Principal Designer",
  industry: "Product Design & Software Consultancy",
  summary:
    "Leads Kestrel Studio across 3 active client retainers (Northstar AI, Harbor Health, Looma Labs), balancing weekly Friday billing, Thursday Figma design critiques, Monday client standups, and Q2 launch handoffs.",
  recurringWorkflows: [
    {
      id: "wf-friday-invoicing",
      label: "Weekly Friday retainer & invoice reconciliation",
      cadence: "Every Friday",
      painPoint:
        "Manually cross-checking Linear hours, retainer caps, and Stripe invoice drafts across 3 accounts.",
      toolsInvolved: ["Stripe", "Linear", "Google Sheets"],
    },
    {
      id: "wf-design-critique",
      label: "Async Figma design review & client sign-off",
      cadence: "Every Thursday",
      painPoint:
        "Client feedback fragments across email replies and Figma comments with no single approval state.",
      toolsInvolved: ["Figma", "Gmail", "Notion"],
    },
    {
      id: "wf-monday-standups",
      label: "Monday multi-account sprint standups",
      cadence: "Every Monday",
      painPoint:
        "Preparing three separate sprint status agendas and tracking owner action items by hand.",
      toolsInvolved: ["Google Calendar", "Linear", "Slack"],
    },
    {
      id: "wf-q2-launch",
      label: "Q2 client launch & QA readiness checks",
      cadence: "Bi-weekly release gates",
      painPoint:
        "Verifying Supabase migrations, staging QA, and Vercel deploy checks across scattered threads.",
      toolsInvolved: ["Supabase", "Vercel", "GitHub"],
    },
  ],
  toolsUsed: ["Figma", "Linear", "Stripe", "Notion", "Google Workspace", "Supabase", "Vercel"],
  upcomingMilestones: [
    {
      id: "ms-q2-northstar",
      title: "Northstar AI Q2 Beta Launch",
      dateIso: "2026-05-15",
      category: "Client Launch",
    },
    {
      id: "ms-harbor-audit",
      title: "Harbor Health Accessibility Sign-Off",
      dateIso: "2026-05-08",
      category: "Design Review",
    },
    {
      id: "ms-monthly-retainers",
      title: "Monthly Retainer Renewal Cycle",
      dateIso: "2026-05-01",
      category: "Billing",
    },
  ],
  focusAreas: [
    "Client Retainer Ops",
    "Async Design Reviews",
    "Sprint Delivery",
    "Production Launches",
  ],
};

export const DEMO_MAYA_LIN_SUGGESTIONS: readonly BuildSuggestionDraft[] = [
  {
    title: "Friday Retainer & Invoice Cockpit",
    summary:
      "Track retainer hours against monthly caps across Northstar AI, Harbor Health, and Looma Labs with one-click invoice readiness.",
    signalLabel: "Weekly Friday invoice & retainer threads",
    stackBadge: "React · Vite · Supabase",
    estimatedCredits: 24,
    seedPrompt:
      "Build a Friday Retainer & Invoice Cockpit for Kestrel Studio to track client retainer caps, log weekly hours, filter invoice stages (draft, ready, sent, paid), and summarize outstanding billing.",
    rank: 1,
  },
  {
    title: "Async Design Review & Sign-Off Portal",
    summary:
      "Centralize Thursday Figma critique frames, stakeholder feedback notes, and clear client approval statuses in one workspace.",
    signalLabel: "Thursday Figma critique & client feedback",
    stackBadge: "React · Vite · Realtime",
    estimatedCredits: 28,
    seedPrompt:
      "Build an Async Design Review & Sign-Off Portal where Kestrel Studio shares Figma frames, captures client critique notes, filters by review status, and records one-click stakeholder approvals.",
    rank: 2,
  },
  {
    title: "Client Sprint Pulse & Standup Hub",
    summary:
      "Run Monday client standups across all active accounts with shared agendas, blocker tracking, and completion metrics.",
    signalLabel: "Monday client standups (3 active accounts)",
    stackBadge: "React · Vite · Analytics",
    estimatedCredits: 22,
    seedPrompt:
      "Build a Client Sprint Pulse & Standup Hub for Monday standups across Northstar AI, Harbor Health, and Looma Labs with agenda capture, owner assignment, and done/open sprint tracking.",
    rank: 3,
  },
  {
    title: "Q2 Launch Readiness Checklist",
    summary:
      "Coordinate database migrations, QA checks, and Vercel production gates with a live release readiness progress bar.",
    signalLabel: "Upcoming Q2 launch & QA handoff milestones",
    stackBadge: "React · Vite · Vercel",
    estimatedCredits: 20,
    seedPrompt:
      "Build a Q2 Launch Readiness Checklist to track Supabase migration gates, QA sign-offs, and Vercel deployment tasks with a live completion progress bar.",
    rank: 4,
  },
];
