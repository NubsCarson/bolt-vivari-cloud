import {
  TIER_DEFINITIONS,
  type ByokProvider,
  type CloudConnectionProvider,
  type CloudConnectionRecord,
  type SubscriptionTier,
} from "@repo/contracts";
import { CloudIntegrationError } from "./types.ts";

export const BYOK_PROVIDERS: readonly ByokProvider[] = [
  "openrouter",
  "anthropic",
  "openai",
  "gemini",
];

export type ByokConnectionProvider = Extract<
  CloudConnectionProvider,
  "byok_openrouter" | "byok_anthropic" | "byok_openai" | "byok_gemini"
>;

export interface ByokProviderStatus {
  readonly provider: ByokProvider;
  readonly connected: boolean;
  readonly accountLabel: string | null;
  readonly updatedAt: number | null;
}

export interface ByokKeyCheckResult {
  readonly ok: boolean;
  readonly normalizedKey?: string;
  readonly reason?: string;
}

export interface ByokAccessDecision {
  readonly allowed: boolean;
  readonly tier: SubscriptionTier;
  readonly requiredTier: "scale";
}

export interface ByokCipherLike {
  encrypt(plaintext: string, purpose: string): string;
  decrypt(ciphertext: string, purpose: string): string;
}

export interface ByokConnectionRepoLike {
  listByUserId(userId: string): readonly CloudConnectionRecord[];
  getByUserAndProvider(
    userId: string,
    provider: CloudConnectionProvider,
  ): CloudConnectionRecord | undefined;
  upsert(input: {
    readonly userId: string;
    readonly provider: CloudConnectionProvider;
    readonly accountLabel: string;
    readonly credentialsEnc: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): CloudConnectionRecord;
  deleteByUserAndProvider(userId: string, provider: CloudConnectionProvider): boolean;
}

export interface ByokKeyVault {
  list(userId: string): readonly ByokProviderStatus[];
  upsert(input: {
    readonly userId: string;
    readonly provider: ByokProvider;
    readonly apiKey: string;
    readonly label?: string;
    readonly now?: number;
  }): {
    readonly provider: ByokProviderStatus;
    readonly providers: readonly ByokProviderStatus[];
  };
  remove(
    userId: string,
    provider: ByokProvider,
  ): {
    readonly disconnected: boolean;
    readonly providers: readonly ByokProviderStatus[];
  };
  decryptApiKey(userId: string, provider: ByokProvider): string | null;
}

const MIN_BYOK_KEY_LENGTH = 8;
const MAX_BYOK_KEY_LENGTH = 512;

export function isByokProvider(value: string): value is ByokProvider {
  return (
    value === "openrouter" ||
    value === "anthropic" ||
    value === "openai" ||
    value === "gemini"
  );
}

export function toByokConnectionProvider(provider: ByokProvider): ByokConnectionProvider {
  return `byok_${provider}`;
}

export function byokCipherPurpose(userId: string, provider: ByokProvider): string {
  return `cloud_connection:${userId}:${toByokConnectionProvider(provider)}`;
}

export function evaluateByokAccess(input: {
  readonly tier: SubscriptionTier;
  readonly isDemo: boolean;
  readonly isLocalZeroKeyMode: boolean;
}): ByokAccessDecision {
  const allowed =
    TIER_DEFINITIONS[input.tier].allowByok || input.isDemo || input.isLocalZeroKeyMode;
  return {
    allowed,
    tier: input.tier,
    requiredTier: "scale",
  };
}

export function checkByokApiKeyFormat(
  provider: ByokProvider,
  rawApiKey: string,
): ByokKeyCheckResult {
  const trimmed = rawApiKey.trim();
  if (!trimmed) {
    return { ok: false, reason: `API key for ${provider} must be non-empty` };
  }
  if (trimmed.length < MIN_BYOK_KEY_LENGTH) {
    return {
      ok: false,
      reason: `API key for ${provider} must be at least ${String(MIN_BYOK_KEY_LENGTH)} characters`,
    };
  }
  if (trimmed.length > MAX_BYOK_KEY_LENGTH) {
    return {
      ok: false,
      reason: `API key for ${provider} exceeds maximum length`,
    };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, reason: `API key for ${provider} must not contain whitespace` };
  }
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    const code = trimmed.charCodeAt(idx);
    if (code < 0x21 || code > 0x7e) {
      return {
        ok: false,
        reason: `API key for ${provider} contains unsupported non-ASCII or control characters`,
      };
    }
  }
  return { ok: true, normalizedKey: trimmed };
}

export function maskByokKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) {
    return "****";
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

export function formatByokAccountLabel(
  apiKey: string,
  customLabel?: string | null,
): string {
  const hint = maskByokKeyHint(apiKey);
  const cleanLabel = customLabel?.trim();
  if (!cleanLabel) {
    return hint;
  }
  return `${cleanLabel} (${hint})`;
}

export function createByokKeyVault(deps: {
  readonly cipher: ByokCipherLike;
  readonly repo: ByokConnectionRepoLike;
}): ByokKeyVault {
  const list = (userId: string): readonly ByokProviderStatus[] => {
    const records = deps.repo.listByUserId(userId);
    const byProvider = new Map<CloudConnectionProvider, CloudConnectionRecord>();
    for (const record of records) {
      byProvider.set(record.provider, record);
    }
    return BYOK_PROVIDERS.map((provider) => {
      const record = byProvider.get(toByokConnectionProvider(provider));
      if (!record) {
        return {
          provider,
          connected: false,
          accountLabel: null,
          updatedAt: null,
        };
      }
      const rawUpdatedAt = record.metadata.updatedAt;
      const updatedAt = typeof rawUpdatedAt === "number" ? rawUpdatedAt : record.createdAt;
      return {
        provider,
        connected: true,
        accountLabel: record.accountLabel,
        updatedAt,
      };
    });
  };

  return {
    list,
    upsert(input) {
      const check = checkByokApiKeyFormat(input.provider, input.apiKey);
      if (!check.ok || !check.normalizedKey) {
        throw new CloudIntegrationError({
          code: "VALIDATION_ERROR",
          message: check.reason ?? "Invalid API key format",
          statusCode: 400,
          provider: "demo",
        });
      }
      const updatedAt = input.now ?? Date.now();
      const connectionProvider = toByokConnectionProvider(input.provider);
      const encrypted = deps.cipher.encrypt(
        JSON.stringify({ apiKey: check.normalizedKey }),
        byokCipherPurpose(input.userId, input.provider),
      );
      const saved = deps.repo.upsert({
        userId: input.userId,
        provider: connectionProvider,
        accountLabel: formatByokAccountLabel(check.normalizedKey, input.label),
        credentialsEnc: encrypted,
        metadata: {
          mode: "byok",
          keyHint: maskByokKeyHint(check.normalizedKey),
          updatedAt,
        },
      });
      return {
        provider: {
          provider: input.provider,
          connected: true,
          accountLabel: saved.accountLabel,
          updatedAt,
        },
        providers: list(input.userId),
      };
    },
    remove(userId, provider) {
      const disconnected = deps.repo.deleteByUserAndProvider(
        userId,
        toByokConnectionProvider(provider),
      );
      return {
        disconnected,
        providers: list(userId),
      };
    },
    decryptApiKey(userId, provider) {
      const record = deps.repo.getByUserAndProvider(userId, toByokConnectionProvider(provider));
      if (!record) {
        return null;
      }
      const raw = deps.cipher.decrypt(record.credentialsEnc, byokCipherPurpose(userId, provider));
      const parsed = JSON.parse(raw) as { readonly apiKey?: string; readonly accessToken?: string };
      const key = parsed.apiKey ?? parsed.accessToken;
      return typeof key === "string" && key.length > 0 ? key : null;
    },
  };
}
