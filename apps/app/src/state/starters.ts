export interface QuickBuildStarter {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly description: string;
  readonly prompt: string;
}

export const QUICK_BUILD_STARTERS: readonly QuickBuildStarter[] = [
  {
    id: "invoice-tracker",
    label: "Invoice Tracker",
    category: "Finance",
    description: "Track retainers, statuses, and CSV exports",
    prompt:
      "Build a clean client invoice and retainer tracker with status filters (draft, sent, paid), quick add form, totals summary, and CSV export.",
  },
  {
    id: "landing-page",
    label: "Landing Page",
    category: "Marketing",
    description: "Minimal hero, pricing toggle, and waitlist",
    prompt:
      "Build a crisp minimalist product landing page with a bold hero, interactive monthly/annual pricing toggle, feature grid, and validated early-access waitlist form.",
  },
  {
    id: "habit-dashboard",
    label: "Habit Dashboard",
    category: "Personal",
    description: "Daily streaks, completion grid, and goals",
    prompt:
      "Build an interactive daily habit and goal dashboard with streak counters, weekly completion grid, category filters, and add/toggle controls.",
  },
  {
    id: "booking-portal",
    label: "Booking Portal",
    category: "Scheduling",
    description: "Pick slots, manage bookings, and confirm",
    prompt:
      "Build a sleek appointment and consultation booking portal with available time slots, service selector, confirmation summary, and upcoming bookings list.",
  },
  {
    id: "saas-dashboard",
    label: "SaaS Dashboard",
    category: "Analytics",
    description: "KPI cards, revenue chart, and customer list",
    prompt:
      "Build a clean monochrome SaaS analytics dashboard with revenue and retention KPI cards, interactive date range filter, activity feed, and searchable customer table.",
  },
  {
    id: "ecommerce-store",
    label: "E-Commerce Store",
    category: "Commerce",
    description: "Product catalog, filters, and cart drawer",
    prompt:
      "Build a modern minimalist e-commerce storefront with category filters, product detail preview, slide-over shopping cart drawer, quantity controls, and order summary.",
  },
  {
    id: "ai-chat-app",
    label: "AI Chat App",
    category: "AI",
    description: "Thread sidebar, prompt bar, and presets",
    prompt:
      "Build a sleek AI chat workspace with a collapsible conversation sidebar, prompt starter chips, markdown message rendering, copy buttons, and simulated streaming replies.",
  },
  {
    id: "portfolio",
    label: "Portfolio",
    category: "Personal",
    description: "Project showcase, bio, and contact form",
    prompt:
      "Build a refined personal portfolio site with a concise bio header, filterable case-study project cards, work timeline, and validated contact form.",
  },
];
