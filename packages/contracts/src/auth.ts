import type { CreditSummary, FreeStarterStatus } from "./billing.ts";

export type GoogleOAuthScope =
  | "openid"
  | "email"
  | "profile"
  | "https://www.googleapis.com/auth/gmail.readonly"
  | "https://www.googleapis.com/auth/calendar.readonly";

export const SIGNED_OUT_ERROR = "You are signed out. Sign in again to go on.";

export const GOOGLE_SIGNIN_SCOPES: readonly GoogleOAuthScope[] = [
  "openid",
  "email",
  "profile",
];

export const GOOGLE_CONTEXT_SCOPES: readonly GoogleOAuthScope[] = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
];

export type GoogleAuthMode = "signin" | "connect_context";

export type AuthProvider = "google";

export interface UserProfile {
  readonly id: string;
  readonly googleSub: string | null;
  readonly email: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly isDemo: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly ipHash: string | null;
  readonly createdAt: number;
}

export interface OAuthTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly provider: AuthProvider;
  readonly scopes: readonly string[];
  readonly accessTokenEnc: string;
  readonly refreshTokenEnc: string | null;
  readonly expiresAt: number | null;
  readonly revokedAt: number | null;
}

export interface AuthMeResponse {
  readonly authenticated: boolean;
  readonly user: UserProfile | null;
  readonly scopes: readonly string[];
  readonly hasContextScopes: boolean;
  readonly isDemo: boolean;
  readonly billing: CreditSummary | null;
  readonly freeStarter?: FreeStarterStatus | null;
}
