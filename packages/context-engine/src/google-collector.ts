import type {
  EphemeralCalendarSignal,
  EphemeralContextSignals,
  EphemeralEmailSignal,
} from "@repo/contracts";
import {
  scrubCalendarEvent,
  scrubGmailMetadataMessage,
  type RawGmailMetadataMessage,
  type RawGoogleCalendarEvent,
} from "./scrub.ts";

export const CONTEXT_SYNC_DEFAULT_WINDOW_DAYS = 30;
export const CONTEXT_SYNC_MAX_EMAIL_THREADS = 40;
export const CONTEXT_SYNC_MAX_CALENDAR_EVENTS = 40;
export const CONTEXT_SYNC_CALENDAR_PAST_DAYS = 14;
export const CONTEXT_SYNC_CALENDAR_FUTURE_DAYS = 30;

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3/calendars/primary";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const DAY_MS = 86_400_000;
const METADATA_BATCH_SIZE = 8;

export class GoogleContextAuthError extends Error {
  readonly code: "GOOGLE_TOKEN_EXPIRED" | "GOOGLE_SCOPE_MISSING" | "GOOGLE_API_ERROR";
  readonly status: number;

  constructor(input: {
    readonly code: "GOOGLE_TOKEN_EXPIRED" | "GOOGLE_SCOPE_MISSING" | "GOOGLE_API_ERROR";
    readonly status: number;
    readonly message: string;
  }) {
    super(input.message);
    this.name = "GoogleContextAuthError";
    this.code = input.code;
    this.status = input.status;
  }
}

function classifyGoogleError(status: number, service: string, detail: string): GoogleContextAuthError {
  if (status === 401) {
    return new GoogleContextAuthError({
      code: "GOOGLE_TOKEN_EXPIRED",
      status,
      message: `${service} access token expired or invalid. Please reconnect Google Context.`,
    });
  }
  if (status === 403) {
    return new GoogleContextAuthError({
      code: "GOOGLE_SCOPE_MISSING",
      status,
      message: `${service} read-only permission is not granted. ${detail.slice(0, 160)}`,
    });
  }
  return new GoogleContextAuthError({
    code: "GOOGLE_API_ERROR",
    status,
    message: `${service} request failed (${String(status)}): ${detail.slice(0, 200)}`,
  });
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

interface GmailListResponse {
  readonly messages?: readonly { readonly id: string; readonly threadId?: string }[];
}

export interface CollectGmailInput {
  readonly accessToken: string;
  readonly windowDays?: number;
  readonly maxThreads?: number;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}

export async function collectGmailSignals(
  input: CollectGmailInput,
): Promise<readonly EphemeralEmailSignal[]> {
  const fetchFn = input.fetchFn ?? fetch;
  const windowDays = Math.min(90, Math.max(1, input.windowDays ?? CONTEXT_SYNC_DEFAULT_WINDOW_DAYS));
  const maxThreads = Math.min(
    CONTEXT_SYNC_MAX_EMAIL_THREADS,
    Math.max(1, input.maxThreads ?? CONTEXT_SYNC_MAX_EMAIL_THREADS),
  );

  const listParams = new URLSearchParams({
    maxResults: String(Math.min(100, maxThreads * 2)),
    q: `newer_than:${String(windowDays)}d -in:spam -in:trash`,
  });

  const listRes = await fetchFn(`${GMAIL_API_BASE}/messages?${listParams.toString()}`, {
    method: "GET",
    headers: { authorization: `Bearer ${input.accessToken}` },
    signal: combineSignal(input.signal, 20_000),
  });

  if (!listRes.ok) {
    const detail = await listRes.text().catch(() => "");
    throw classifyGoogleError(listRes.status, "Gmail", detail);
  }

  const listData = (await listRes.json()) as GmailListResponse;
  const seenThreads = new Set<string>();
  const selectedIds: string[] = [];

  for (const entry of listData.messages ?? []) {
    const threadKey = entry.threadId ?? entry.id;
    if (seenThreads.has(threadKey)) {
      continue;
    }
    seenThreads.add(threadKey);
    selectedIds.push(entry.id);
    if (selectedIds.length >= maxThreads) {
      break;
    }
  }

  const signals: EphemeralEmailSignal[] = [];

  for (let offset = 0; offset < selectedIds.length; offset += METADATA_BATCH_SIZE) {
    const batch = selectedIds.slice(offset, offset + METADATA_BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (messageId) => {
        const metaParams = new URLSearchParams({ format: "metadata" });
        metaParams.append("metadataHeaders", "Subject");
        metaParams.append("metadataHeaders", "From");
        metaParams.append("metadataHeaders", "Date");

        const res = await fetchFn(
          `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?${metaParams.toString()}`,
          {
            method: "GET",
            headers: { authorization: `Bearer ${input.accessToken}` },
            signal: combineSignal(input.signal, 15_000),
          },
        );
        if (!res.ok) {
          return null;
        }
        const raw = (await res.json()) as RawGmailMetadataMessage;
        return scrubGmailMetadataMessage(raw);
      }),
    );

    for (const item of batchResults) {
      if (item) {
        signals.push(item);
      }
    }
  }

  return signals;
}

interface CalendarEventsListResponse {
  readonly items?: readonly RawGoogleCalendarEvent[];
}

export interface CollectCalendarInput {
  readonly accessToken: string;
  readonly pastDays?: number;
  readonly futureDays?: number;
  readonly maxEvents?: number;
  readonly now?: number;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}

export async function collectCalendarSignals(
  input: CollectCalendarInput,
): Promise<readonly EphemeralCalendarSignal[]> {
  const fetchFn = input.fetchFn ?? fetch;
  const nowMs = input.now ?? Date.now();
  const pastDays = Math.max(1, input.pastDays ?? CONTEXT_SYNC_CALENDAR_PAST_DAYS);
  const futureDays = Math.max(1, input.futureDays ?? CONTEXT_SYNC_CALENDAR_FUTURE_DAYS);
  const maxEvents = Math.min(
    CONTEXT_SYNC_MAX_CALENDAR_EVENTS,
    Math.max(1, input.maxEvents ?? CONTEXT_SYNC_MAX_CALENDAR_EVENTS),
  );

  const timeMin = new Date(nowMs - pastDays * DAY_MS).toISOString();
  const timeMax = new Date(nowMs + futureDays * DAY_MS).toISOString();

  const params = new URLSearchParams({
    timeMin,
    timeMax,
    maxResults: String(maxEvents),
    singleEvents: "true",
    orderBy: "startTime",
  });

  const res = await fetchFn(`${CALENDAR_API_BASE}/events?${params.toString()}`, {
    method: "GET",
    headers: { authorization: `Bearer ${input.accessToken}` },
    signal: combineSignal(input.signal, 20_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw classifyGoogleError(res.status, "Google Calendar", detail);
  }

  const data = (await res.json()) as CalendarEventsListResponse;
  const signals: EphemeralCalendarSignal[] = [];

  for (const rawEvent of data.items ?? []) {
    const scrubbed = scrubCalendarEvent(rawEvent);
    if (scrubbed) {
      signals.push(scrubbed);
    }
    if (signals.length >= maxEvents) {
      break;
    }
  }

  return signals;
}

export interface CollectGoogleContextInput {
  readonly accessToken: string;
  readonly windowDays?: number;
  readonly maxThreads?: number;
  readonly maxEvents?: number;
  readonly now?: number;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}

export async function collectGoogleContextSignals(
  input: CollectGoogleContextInput,
): Promise<EphemeralContextSignals> {
  const windowDays = input.windowDays ?? CONTEXT_SYNC_DEFAULT_WINDOW_DAYS;
  const [emails, calendarEvents] = await Promise.all([
    collectGmailSignals({
      accessToken: input.accessToken,
      windowDays,
      ...(typeof input.maxThreads === "number" ? { maxThreads: input.maxThreads } : {}),
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    }),
    collectCalendarSignals({
      accessToken: input.accessToken,
      ...(typeof input.maxEvents === "number" ? { maxEvents: input.maxEvents } : {}),
      ...(typeof input.now === "number" ? { now: input.now } : {}),
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    }),
  ]);

  return {
    sourceMode: "google_live",
    windowDays,
    emails,
    calendarEvents,
  };
}

export async function revokeGoogleOAuthToken(input: {
  readonly token: string;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<{ readonly revoked: boolean }> {
  const fetchFn = input.fetchFn ?? fetch;
  const body = new URLSearchParams({ token: input.token });
  const response = await fetchFn(GOOGLE_REVOKE_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: combineSignal(input.signal, 15_000),
  });

  if (response.ok || response.status === 400) {
    return { revoked: true };
  }
  return { revoked: false };
}
