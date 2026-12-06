export interface QuickBuildStarter {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly prompt: string;
}

export const QUICK_BUILD_STARTERS: readonly QuickBuildStarter[] = [
  {
    id: "invoice-tracker",
    label: "Invoice Tracker",
    description: "Track retainers, statuses, and CSV exports",
    prompt:
      "Build a clean client invoice and retainer tracker with status filters (draft, sent, paid), quick add form, totals summary, and CSV export.",
  },
  {
    id: "landing-page",
    label: "Landing Page",
    description: "Crisp monochrome hero, pricing, and waitlist",
    prompt:
      "Build a crisp minimalist product landing page with a bold hero, interactive monthly/annual pricing toggle, feature grid, and validated early-access waitlist form.",
  },
  {
    id: "habit-dashboard",
    label: "Habit Dashboard",
    description: "Daily streaks, completion grid, and goals",
    prompt:
      "Build an interactive daily habit and goal dashboard with streak counters, weekly completion grid, category filters, and add/toggle controls.",
  },
  {
    id: "booking-portal",
    label: "Booking Portal",
    description: "Pick slots, manage bookings, and confirm",
    prompt:
      "Build a sleek appointment and consultation booking portal with available time slots, service selector, confirmation summary, and upcoming bookings list.",
  },
];
