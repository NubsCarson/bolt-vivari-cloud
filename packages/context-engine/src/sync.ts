import type {
  AgentRuntimeAdapter,
  BuildSuggestionDraft,
  ContextSourceMode,
  ContextSourceStats,
  EphemeralContextSignals,
  PersonalContextProfile,
} from "@repo/contracts";
import { z } from "zod";
import {
  DEMO_MAYA_LIN_PROFILE,
  DEMO_MAYA_LIN_SUGGESTIONS,
  createDemoMayaLinSignals,
} from "./demo-fixture.ts";
import {
  CONTEXT_SYNC_DEFAULT_WINDOW_DAYS,
  GoogleContextAuthError,
  collectGoogleContextSignals,
} from "./google-collector.ts";

export interface SyncPersonalContextInput {
  readonly userId: string;
  readonly sourceMode: ContextSourceMode;
  readonly accessToken?: string | null;
  readonly runtimeAdapter?: AgentRuntimeAdapter;
  readonly windowDays?: number;
  readonly maxThreads?: number;
  readonly maxEvents?: number;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

export interface SyncPersonalContextResult {
  readonly sourceMode: ContextSourceMode;
  readonly profile: PersonalContextProfile;
  readonly suggestions: readonly BuildSuggestionDraft[];
  readonly sourceStats: ContextSourceStats;
  readonly usage: {
    readonly provider: string;
    readonly model: string;
    readonly exactCostMicroUsd: number;
  };
}

function normalizeSuggestions(
  suggestions: readonly BuildSuggestionDraft[],
): readonly BuildSuggestionDraft[] {
  const clamped = suggestions.slice(0, 5).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
  return clamped;
}

export async function syncPersonalContext(
  input: SyncPersonalContextInput,
): Promise<SyncPersonalContextResult> {
  const nowMs = input.now ?? Date.now();
  const windowDays = input.windowDays ?? CONTEXT_SYNC_DEFAULT_WINDOW_DAYS;

  if (input.sourceMode === "manual") {
    return {
      sourceMode: "manual",
      profile: {
        role: "Builder",
        industry: "Software",
        summary: "Manual workspace context configured without Gmail or Calendar sync.",
        recurringWorkflows: [],
        toolsUsed: [],
        upcomingMilestones: [],
        focusAreas: [],
      },
      suggestions: [],
      sourceStats: {
        emailsAnalyzed: 0,
        calendarEventsAnalyzed: 0,
        lastWindowDays: windowDays,
        syncedAt: nowMs,
      },
      usage: {
        provider: "manual",
        model: "none",
        exactCostMicroUsd: 0,
      },
    };
  }

  let ephemeralSignals: EphemeralContextSignals;
  if (input.sourceMode === "demo_seed") {
    ephemeralSignals = createDemoMayaLinSignals(nowMs);
  } else {
    if (!input.accessToken || input.accessToken.trim().length === 0) {
      throw new GoogleContextAuthError({
        code: "GOOGLE_SCOPE_MISSING",
        status: 403,
        message: "Connect Google Gmail and Calendar read-only access before syncing live context.",
      });
    }
    ephemeralSignals = await collectGoogleContextSignals({
      accessToken: input.accessToken,
      windowDays,
      ...(typeof input.maxThreads === "number" ? { maxThreads: input.maxThreads } : {}),
      ...(typeof input.maxEvents === "number" ? { maxEvents: input.maxEvents } : {}),
      now: nowMs,
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  const emailsAnalyzed = ephemeralSignals.emails.length;
  const calendarEventsAnalyzed = ephemeralSignals.calendarEvents.length;

  let profile: PersonalContextProfile;
  let suggestions: readonly BuildSuggestionDraft[];
  let usage: { readonly provider: string; readonly model: string; readonly exactCostMicroUsd: number };

  if (input.runtimeAdapter) {
    const extracted = await input.runtimeAdapter.extractContextProfile({
      userId: input.userId,
      signals: ephemeralSignals,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    profile = extracted.profile;
    suggestions = normalizeSuggestions(extracted.suggestions);
    usage = extracted.usage;
  } else if (input.sourceMode === "demo_seed") {
    profile = DEMO_MAYA_LIN_PROFILE;
    suggestions = DEMO_MAYA_LIN_SUGGESTIONS;
    usage = {
      provider: "demo_seed",
      model: "demo/maya-lin-fixture",
      exactCostMicroUsd: 0,
    };
  } else {
    throw new Error("A runtimeAdapter is required to extract live Google context.");
  }

  const sourceStats: ContextSourceStats = {
    emailsAnalyzed,
    calendarEventsAnalyzed,
    lastWindowDays: ephemeralSignals.windowDays,
    syncedAt: nowMs,
  };

  return {
    sourceMode: input.sourceMode,
    profile,
    suggestions,
    sourceStats,
    usage,
  };
}

export const personalContextProfilePatchSchema = z.object({
  role: z.string().min(1).max(160).optional(),
  industry: z.string().min(1).max(160).optional(),
  summary: z.string().min(1).max(1000).optional(),
  recurringWorkflows: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        cadence: z.string().min(1),
        painPoint: z.string().min(1),
        toolsInvolved: z.array(z.string().min(1)).max(12),
      }),
    )
    .max(10)
    .optional(),
  toolsUsed: z.array(z.string().min(1)).max(20).optional(),
  upcomingMilestones: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        dateIso: z.string().nullable(),
        category: z.string().min(1),
      }),
    )
    .max(10)
    .optional(),
  focusAreas: z.array(z.string().min(1)).max(10).optional(),
});

export function applyProfilePatch(
  existing: PersonalContextProfile,
  patch: Partial<PersonalContextProfile>,
): PersonalContextProfile {
  const validated = personalContextProfilePatchSchema.parse(patch);
  return {
    role: validated.role ?? existing.role,
    industry: validated.industry ?? existing.industry,
    summary: validated.summary ?? existing.summary,
    recurringWorkflows: validated.recurringWorkflows ?? existing.recurringWorkflows,
    toolsUsed: validated.toolsUsed ?? existing.toolsUsed,
    upcomingMilestones: validated.upcomingMilestones ?? existing.upcomingMilestones,
    focusAreas: validated.focusAreas ?? existing.focusAreas,
  };
}
