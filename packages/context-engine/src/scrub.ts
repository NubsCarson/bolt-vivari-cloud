import type { EphemeralCalendarSignal, EphemeralEmailSignal } from "@repo/contracts";

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function decodeBasicHtmlEntities(input: string): string {
  return input.replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (match) => {
    const key = match.toLowerCase();
    return HTML_ENTITY_MAP[key] ?? " ";
  });
}

export function scrubSignalText(raw: string, maxLength: number): string {
  let cleaned = raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  cleaned = decodeBasicHtmlEntities(cleaned)
    .replace(/data:[a-z0-9/+.-]+;base64,[a-z0-9+/=]+/gi, " ")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[redacted-email]")
    .replace(/\b[0-9a-f]{24,}\b/gi, " ")
    .replace(/(^|\n)\s*>.*$/gm, " ")
    .replace(/\bOn\s+[A-Z][a-z]{2},\s+[\s\S]{0,120}?wrote:[\s\S]*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function extractDomainFromAddress(rawAddress: string | null | undefined): string {
  if (!rawAddress) {
    return "unknown";
  }
  const emailMatch = /@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/.exec(rawAddress);
  if (emailMatch && emailMatch[1]) {
    return emailMatch[1].toLowerCase();
  }
  return "unknown";
}

export interface RawGmailHeader {
  readonly name?: string;
  readonly value?: string;
}

export interface RawGmailMetadataMessage {
  readonly id?: string;
  readonly threadId?: string;
  readonly snippet?: string;
  readonly internalDate?: string;
  readonly labelIds?: readonly string[];
  readonly payload?: {
    readonly headers?: readonly RawGmailHeader[];
  };
}

const ALLOWED_SAFE_GMAIL_LABELS = new Set([
  "INBOX",
  "SENT",
  "IMPORTANT",
  "STARRED",
  "CATEGORY_UPDATES",
  "CATEGORY_PERSONAL",
  "CATEGORY_FORUMS",
  "UNREAD",
]);

function findHeaderValue(headers: readonly RawGmailHeader[] | undefined, name: string): string {
  if (!headers) {
    return "";
  }
  const target = name.toLowerCase();
  for (const header of headers) {
    if (header.name?.toLowerCase() === target && typeof header.value === "string") {
      return header.value;
    }
  }
  return "";
}

function normalizeIsoDate(rawDate: string | undefined, internalDateMs: string | undefined): string {
  if (internalDateMs) {
    const ms = Number(internalDateMs);
    if (Number.isFinite(ms) && ms > 0) {
      return new Date(ms).toISOString();
    }
  }
  if (rawDate) {
    const parsed = Date.parse(rawDate);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

export function scrubGmailMetadataMessage(raw: RawGmailMetadataMessage): EphemeralEmailSignal | null {
  const headers = raw.payload?.headers;
  const rawSubject = findHeaderValue(headers, "Subject");
  const rawFrom = findHeaderValue(headers, "From");
  const rawDate = findHeaderValue(headers, "Date");

  const subject = scrubSignalText(rawSubject, 140);
  const snippet = scrubSignalText(raw.snippet ?? "", 220);

  if (subject.length === 0 && snippet.length === 0) {
    return null;
  }

  const labels = (raw.labelIds ?? []).filter((label) => ALLOWED_SAFE_GMAIL_LABELS.has(label));

  return {
    subject: subject || "(No subject)",
    snippet,
    senderDomain: extractDomainFromAddress(rawFrom),
    dateIso: normalizeIsoDate(rawDate, raw.internalDate),
    labels,
  };
}

export interface RawGoogleCalendarEvent {
  readonly summary?: string;
  readonly status?: string;
  readonly recurrence?: readonly string[];
  readonly recurringEventId?: string;
  readonly start?: {
    readonly dateTime?: string;
    readonly date?: string;
  };
  readonly attendees?: readonly { readonly email?: string }[];
  readonly organizer?: {
    readonly email?: string;
    readonly self?: boolean;
  };
}

export function scrubCalendarEvent(raw: RawGoogleCalendarEvent): EphemeralCalendarSignal | null {
  if (raw.status === "cancelled") {
    return null;
  }
  const summary = scrubSignalText(raw.summary ?? "", 140);
  if (summary.length === 0) {
    return null;
  }

  const startRaw = raw.start?.dateTime ?? raw.start?.date;
  const startIso =
    startRaw && Number.isFinite(Date.parse(startRaw))
      ? new Date(startRaw).toISOString()
      : new Date().toISOString();

  const recurrenceRule = raw.recurrence?.[0]
    ? scrubSignalText(raw.recurrence[0], 80)
    : raw.recurringEventId
      ? "RECURRING"
      : null;

  const organizerDomain = raw.organizer?.self
    ? "self"
    : raw.organizer?.email
      ? extractDomainFromAddress(raw.organizer.email)
      : null;

  return {
    summary,
    recurrence: recurrenceRule,
    startIso,
    attendeeCount: raw.attendees?.length ?? 1,
    organizerDomain,
  };
}
