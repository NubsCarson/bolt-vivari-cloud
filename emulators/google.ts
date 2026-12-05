import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface GoogleEmulatorState {
  readonly revokedTokens: Set<string>;
}

export async function startGoogleEmulator(): Promise<RunningLoopbackEmulator<GoogleEmulatorState>> {
  return startLoopbackEmulator<GoogleEmulatorState>({
    createInitialState: () => ({
      revokedTokens: new Set<string>(),
    }),
    handleRequest: (ctx, res) => {
      if (ctx.method === "POST" && ctx.pathname === "/token") {
        sendEmulatorJson(res, 200, {
          access_token: "google_emu_access_token",
          refresh_token: "google_emu_refresh_token",
          expires_in: 3600,
          token_type: "Bearer",
          scope:
            "openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly",
        });
        return;
      }

      if (ctx.method === "POST" && ctx.pathname === "/revoke") {
        const token = ctx.url.searchParams.get("token") ?? "unknown";
        ctx.state.revokedTokens.add(token);
        sendEmulatorJson(res, 200, { revoked: true });
        return;
      }

      if (ctx.method === "GET" && ctx.pathname === "/oauth2/v3/userinfo") {
        sendEmulatorJson(res, 200, {
          sub: "google-emu-sub-001",
          email: "maya.lin@studio.example",
          name: "Maya Lin",
          picture: "https://lh3.googleusercontent.example/maya.png",
        });
        return;
      }

      if (ctx.method === "GET" && ctx.pathname === "/gmail/v1/users/me/messages") {
        sendEmulatorJson(res, 200, {
          messages: [{ id: "msg_emu_01", threadId: "thr_emu_01" }],
          resultSizeEstimate: 1,
        });
        return;
      }

      if (ctx.method === "GET" && ctx.pathname === "/calendar/v3/calendars/primary/events") {
        sendEmulatorJson(res, 200, {
          items: [
            {
              id: "cal_emu_01",
              summary: "Weekly Friday Client Invoice Review",
              start: { dateTime: "2026-12-11T16:00:00Z" },
              attendees: [{ email: "maya.lin@studio.example" }],
            },
          ],
        });
      }
    },
  });
}
