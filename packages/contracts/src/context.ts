export type ContextSourceMode = "google_live" | "demo_seed" | "manual";

export type SuggestionStatus = "active" | "dismissed" | "launched";

export interface RecurringWorkflowSignal {
  readonly id: string;
  readonly label: string;
  readonly cadence: string;
  readonly painPoint: string;
  readonly toolsInvolved: readonly string[];
}

export interface UpcomingMilestoneSignal {
  readonly id: string;
  readonly title: string;
  readonly dateIso: string | null;
  readonly category: string;
}

export interface PersonalContextProfile {
  readonly role: string;
  readonly industry: string;
  readonly summary: string;
  readonly recurringWorkflows: readonly RecurringWorkflowSignal[];
  readonly toolsUsed: readonly string[];
  readonly upcomingMilestones: readonly UpcomingMilestoneSignal[];
  readonly focusAreas: readonly string[];
}

export interface ContextSourceStats {
  readonly emailsAnalyzed: number;
  readonly calendarEventsAnalyzed: number;
  readonly lastWindowDays: number;
  readonly syncedAt: number;
}

export interface ContextProfileRecord {
  readonly id: string;
  readonly userId: string;
  readonly sourceMode: ContextSourceMode;
  readonly profile: PersonalContextProfile;
  readonly sourceStats: ContextSourceStats;
  readonly syncedAt: number;
  readonly expiresAt: number | null;
}

export interface BuildSuggestionDraft {
  readonly title: string;
  readonly summary: string;
  readonly signalLabel: string;
  readonly stackBadge: string;
  readonly estimatedCredits: number;
  readonly seedPrompt: string;
  readonly rank: number;
}

export interface BuildSuggestion extends BuildSuggestionDraft {
  readonly id: string;
  readonly userId: string;
  readonly profileId: string;
  readonly status: SuggestionStatus;
  readonly createdAt: number;
}

export interface EphemeralEmailSignal {
  readonly subject: string;
  readonly snippet: string;
  readonly senderDomain: string;
  readonly dateIso: string;
  readonly labels: readonly string[];
}

export interface EphemeralCalendarSignal {
  readonly summary: string;
  readonly recurrence: string | null;
  readonly startIso: string;
  readonly attendeeCount: number;
  readonly organizerDomain: string | null;
}

export interface EphemeralContextSignals {
  readonly sourceMode: ContextSourceMode;
  readonly windowDays: number;
  readonly emails: readonly EphemeralEmailSignal[];
  readonly calendarEvents: readonly EphemeralCalendarSignal[];
}

export interface ContextProfileResponse {
  readonly connected: boolean;
  readonly sourceMode: ContextSourceMode | null;
  readonly profile: ContextProfileRecord | null;
  readonly suggestions: readonly BuildSuggestion[];
}

export interface UpdateContextProfileInput {
  readonly profile?: Partial<PersonalContextProfile>;
  readonly dismissSuggestionId?: string;
  readonly launchSuggestionId?: string;
}
