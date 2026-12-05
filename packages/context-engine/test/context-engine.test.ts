import type {
  AgentRuntimeAdapter,
  EphemeralContextSignals,
  ExtractContextProfileResult,
} from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  CONTEXT_SYNC_MAX_CALENDAR_EVENTS,
  CONTEXT_SYNC_MAX_EMAIL_THREADS,
  DEMO_MAYA_LIN_PROFILE,
  DEMO_MAYA_LIN_SIGNALS,
  DEMO_MAYA_LIN_SUGGESTIONS,
  GoogleContextAuthError,
  applyProfilePatch,
  collectGoogleContextSignals,
  revokeGoogleOAuthToken,
  scrubCalendarEvent,
  scrubGmailMetadataMessage,
  scrubSignalText,
  syncPersonalContext,
} from "../src/index.ts";

describe("@repo/context-engine", () => {
  test("scrubs HTML, scripts, base64 blobs, emails, URLs, and quoted replies in-memory", () => {
    const dirty =
      "<style>body{color:red}</style><script>alert(1)</script><p>Friday invoice for alice@northstar.ai at https://evil.example/track?id=123 data:image/png;base64,AAAA1111</p>\n> quoted reply\nOn Mon, Apr 20 wrote: old text";
    const clean = scrubSignalText(dirty, 200);

    expect(clean).not.toContain("<style>");
    expect(clean).not.toContain("<script>");
    expect(clean).not.toContain("alice@northstar.ai");
    expect(clean).not.toContain("https://evil.example");
    expect(clean).not.toContain("base64");
    expect(clean).not.toContain("quoted reply");
    expect(clean).toContain("Friday invoice");

    const scrubbedEmail = scrubGmailMetadataMessage({
      id: "m1",
      threadId: "t1",
      snippet: "<b>Review</b> invoice from billing@stripe.com",
      internalDate: String(Date.UTC(2026, 3, 20, 12, 0, 0)),
      labelIds: ["INBOX", "IMPORTANT", "CUSTOM_PRIVATE_LABEL"],
      payload: {
        headers: [
          { name: "Subject", value: "Friday Retainer Invoice" },
          { name: "From", value: "Stripe Billing <billing@stripe.com>" },
        ],
      },
    });

    expect(scrubbedEmail).toEqual({
      subject: "Friday Retainer Invoice",
      snippet: "Review invoice from [redacted-email]",
      senderDomain: "stripe.com",
      dateIso: "2026-04-20T12:00:00.000Z",
      labels: ["INBOX", "IMPORTANT"],
    });

    expect(
      scrubCalendarEvent({
        summary: "Cancelled sync",
        status: "cancelled",
      }),
    ).toBeNull();

    const scrubbedEvent = scrubCalendarEvent({
      summary: "Monday Standup — Northstar AI",
      status: "confirmed",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
      start: { dateTime: "2026-04-27T16:00:00Z" },
      attendees: [{ email: "a@northstar.ai" }, { email: "b@northstar.ai" }],
      organizer: { email: "pm@northstar.ai" },
    });

    expect(scrubbedEvent).toEqual({
      summary: "Monday Standup — Northstar AI",
      recurrence: "RRULE:FREQ=WEEKLY;BYDAY=MO",
      startIso: "2026-04-27T16:00:00.000Z",
      attendeeCount: 2,
      organizerDomain: "northstar.ai",
    });
  });

  test("collectGoogleContextSignals deduplicates threads, requests metadata only, and enforces bounds", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url.includes("/gmail/v1/users/me/messages?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                { id: "m1", threadId: "thread-1" },
                { id: "m2", threadId: "thread-1" },
                { id: "m3", threadId: "thread-2" },
              ],
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes("/gmail/v1/users/me/messages/m1")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "m1",
              threadId: "thread-1",
              snippet: "Hours summary for Friday invoice",
              internalDate: String(Date.UTC(2026, 3, 22, 15, 0, 0)),
              labelIds: ["INBOX"],
              payload: {
                headers: [
                  { name: "Subject", value: "Friday Retainer Hours" },
                  { name: "From", value: "Ops <ops@northstar.ai>" },
                ],
              },
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes("/gmail/v1/users/me/messages/m3")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "m3",
              threadId: "thread-2",
              snippet: "Figma comments ready for review",
              internalDate: String(Date.UTC(2026, 3, 21, 15, 0, 0)),
              labelIds: ["INBOX"],
              payload: {
                headers: [
                  { name: "Subject", value: "Figma Critique" },
                  { name: "From", value: "Figma <no-reply@figma.com>" },
                ],
              },
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                summary: "Thursday Design Critique",
                status: "confirmed",
                recurringEventId: "rec-1",
                start: { dateTime: "2026-04-23T17:00:00Z" },
                attendees: [{ email: "maya@kestrelstudio.demo" }],
                organizer: { self: true },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    };

    const signals = await collectGoogleContextSignals({
      accessToken: "ya29.test-token",
      fetchFn: mockFetch,
      now: Date.UTC(2026, 3, 24, 16, 0, 0),
    });

    expect(signals.sourceMode).toBe("google_live");
    expect(signals.emails).toHaveLength(2);
    expect(signals.calendarEvents).toHaveLength(1);
    expect(requestedUrls.some((u) => u.includes("format=metadata"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("format=full"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("messages/m2"))).toBe(false);
  });

  test("handles Google 401/403 auth errors and idempotent token revocation", async () => {
    const expiredFetch: typeof fetch = () =>
      Promise.resolve(new Response("Token expired", { status: 401 }));

    await expect(
      collectGoogleContextSignals({ accessToken: "expired", fetchFn: expiredFetch }),
    ).rejects.toMatchObject({
      name: "GoogleContextAuthError",
      code: "GOOGLE_TOKEN_EXPIRED",
      status: 401,
    });

    let revokedBody = "";
    const revokeFetch: typeof fetch = (_input, init) => {
      revokedBody = typeof init?.body === "string" ? init.body : "";
      return Promise.resolve(new Response("", { status: 400 }));
    };

    const revokeResult = await revokeGoogleOAuthToken({
      token: "ya29.revoke-me",
      fetchFn: revokeFetch,
    });
    expect(revokeResult.revoked).toBe(true);
    expect(revokedBody).toBe("token=ya29.revoke-me");
  });

  test("Maya Lin demo fixture contains 18 emails, 12 calendar events, and 4 grounded suggestions", () => {
    expect(CONTEXT_SYNC_MAX_EMAIL_THREADS).toBe(40);
    expect(CONTEXT_SYNC_MAX_CALENDAR_EVENTS).toBe(40);
    expect(DEMO_MAYA_LIN_SIGNALS.emails).toHaveLength(18);
    expect(DEMO_MAYA_LIN_SIGNALS.calendarEvents).toHaveLength(12);
    expect(DEMO_MAYA_LIN_SUGGESTIONS).toHaveLength(4);
    expect(DEMO_MAYA_LIN_PROFILE.role).toContain("Product Studio Founder");
    for (const suggestion of DEMO_MAYA_LIN_SUGGESTIONS) {
      expect(suggestion.signalLabel.length).toBeGreaterThan(5);
      expect(suggestion.stackBadge.length).toBeGreaterThan(5);
      expect(suggestion.estimatedCredits).toBeGreaterThan(0);
      expect(suggestion.seedPrompt.length).toBeGreaterThan(40);
    }
  });

  test("syncPersonalContext discards raw signals, persists structured output only, and supports profile patching", async () => {
    let capturedSignals: EphemeralContextSignals | null = null;
    const fakeAdapter: AgentRuntimeAdapter = {
      id: "mock_demo",
      streamTurn() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => Promise.resolve({ value: undefined, done: true }),
            };
          },
        };
      },
      extractContextProfile(input): Promise<ExtractContextProfileResult> {
        capturedSignals = input.signals;
        return Promise.resolve({
          profile: DEMO_MAYA_LIN_PROFILE,
          suggestions: DEMO_MAYA_LIN_SUGGESTIONS,
          usage: { provider: "mock_demo", model: "demo/fast", exactCostMicroUsd: 3500 },
        });
      },
      planRepair() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => Promise.resolve({ value: undefined, done: true }),
            };
          },
        };
      },
    };

    const synced = await syncPersonalContext({
      userId: "demo-user",
      sourceMode: "demo_seed",
      runtimeAdapter: fakeAdapter,
      now: 1_750_000_000_000,
    });

    expect(capturedSignals).not.toBeNull();
    expect(synced.sourceStats).toEqual({
      emailsAnalyzed: 18,
      calendarEventsAnalyzed: 12,
      lastWindowDays: 30,
      syncedAt: 1_750_000_000_000,
    });
    expect("emails" in synced).toBe(false);
    expect("calendarEvents" in synced).toBe(false);
    expect(synced.suggestions).toHaveLength(4);

    const patched = applyProfilePatch(synced.profile, {
      focusAreas: ["Client Retainer Ops", "AI Prototyping"],
      toolsUsed: ["Figma", "Linear", "Supabase"],
    });
    expect(patched.role).toBe(synced.profile.role);
    expect(patched.focusAreas).toEqual(["Client Retainer Ops", "AI Prototyping"]);
    expect(patched.toolsUsed).toEqual(["Figma", "Linear", "Supabase"]);

    await expect(
      syncPersonalContext({
        userId: "live-user",
        sourceMode: "google_live",
        accessToken: null,
        runtimeAdapter: fakeAdapter,
      }),
    ).rejects.toBeInstanceOf(GoogleContextAuthError);
  });
});
