import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { CloudConnectionProvider, CloudConnectionRecord } from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  BYOK_PROVIDERS,
  byokCipherPurpose,
  checkByokApiKeyFormat,
  CloudIntegrationError,
  createByokKeyVault,
  evaluateByokAccess,
  formatByokAccountLabel,
  isByokProvider,
  maskByokKeyHint,
  toByokConnectionProvider,
  type ByokCipherLike,
  type ByokConnectionRepoLike,
} from "../src/index.ts";

function createTestAesCipher(masterKey: string): ByokCipherLike {
  const salt = Buffer.from("byok-unit-test-salt-v1", "utf8");
  const derive = (purpose: string) =>
    Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "utf8"), salt, Buffer.from(purpose, "utf8"), 32));
  return {
    encrypt(plaintext: string, purpose: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", derive(purpose), iv);
      cipher.setAAD(Buffer.from(purpose, "utf8"));
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
    },
    decrypt(ciphertext: string, purpose: string): string {
      const parts = ciphertext.split(":");
      const iv = Buffer.from(parts[1] ?? "", "base64url");
      const tag = Buffer.from(parts[2] ?? "", "base64url");
      const data = Buffer.from(parts[3] ?? "", "base64url");
      const decipher = createDecipheriv("aes-256-gcm", derive(purpose), iv);
      decipher.setAAD(Buffer.from(purpose, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    },
  };
}

function createInMemoryConnectionRepo(): {
  readonly repo: ByokConnectionRepoLike;
  readonly rawRecords: Map<string, CloudConnectionRecord>;
} {
  const rawRecords = new Map<string, CloudConnectionRecord>();
  let seq = 0;

  const keyFor = (userId: string, provider: CloudConnectionProvider) => `${userId}:${provider}`;

  const repo: ByokConnectionRepoLike = {
    listByUserId(userId: string): readonly CloudConnectionRecord[] {
      return [...rawRecords.values()].filter((record) => record.userId === userId);
    },
    getByUserAndProvider(userId: string, provider: CloudConnectionProvider) {
      return rawRecords.get(keyFor(userId, provider));
    },
    upsert(input) {
      const key = keyFor(input.userId, input.provider);
      const existing = rawRecords.get(key);
      seq += 1;
      const record: CloudConnectionRecord = {
        id: existing?.id ?? `cld_${String(seq)}`,
        userId: input.userId,
        provider: input.provider,
        accountLabel: input.accountLabel,
        credentialsEnc: input.credentialsEnc,
        metadata: input.metadata ?? {},
        createdAt: existing?.createdAt ?? 1_700_000_000_000 + seq,
      };
      rawRecords.set(key, record);
      return record;
    },
    deleteByUserAndProvider(userId: string, provider: CloudConnectionProvider): boolean {
      return rawRecords.delete(keyFor(userId, provider));
    },
  };

  return { repo, rawRecords };
}

describe("BYOK provider validation, masking, and tier guard", () => {
  test("validates provider slugs, key formats, and masks key hints safely", () => {
    expect(BYOK_PROVIDERS).toEqual(["openrouter", "anthropic", "openai", "gemini"]);
    expect(isByokProvider("openrouter")).toBe(true);
    expect(isByokProvider("gemini")).toBe(true);
    expect(isByokProvider("supabase")).toBe(false);
    expect(toByokConnectionProvider("anthropic")).toBe("byok_anthropic");
    expect(byokCipherPurpose("usr_9", "openai")).toBe("cloud_connection:usr_9:byok_openai");

    expect(checkByokApiKeyFormat("openrouter", "  sk-or-v1-abc123456789xyz  ")).toEqual({
      ok: true,
      normalizedKey: "sk-or-v1-abc123456789xyz",
    });
    expect(checkByokApiKeyFormat("openai", "").ok).toBe(false);
    expect(checkByokApiKeyFormat("openai", "short").ok).toBe(false);
    expect(checkByokApiKeyFormat("anthropic", "sk-ant has spaces").ok).toBe(false);
    expect(checkByokApiKeyFormat("gemini", "AIza12345\nnewline").ok).toBe(false);
    expect(checkByokApiKeyFormat("gemini", "a".repeat(513)).ok).toBe(false);

    expect(maskByokKeyHint("sk-or-v1-abcdef1234569f2a")).toBe("sk-o...9f2a");
    expect(maskByokKeyHint("12345678")).toBe("****");
    expect(formatByokAccountLabel("sk-or-v1-abcdef1234569f2a")).toBe("sk-o...9f2a");
    expect(formatByokAccountLabel("sk-or-v1-abcdef1234569f2a", "Studio Key")).toBe(
      "Studio Key (sk-o...9f2a)",
    );
  });

  test("enforces Scale tier on hosted accounts while allowing Demo and local zero-key modes", () => {
    expect(
      evaluateByokAccess({ tier: "free", isDemo: false, isLocalZeroKeyMode: false }),
    ).toEqual({ allowed: false, tier: "free", requiredTier: "scale" });

    expect(
      evaluateByokAccess({ tier: "pro", isDemo: false, isLocalZeroKeyMode: false }),
    ).toEqual({ allowed: false, tier: "pro", requiredTier: "scale" });

    expect(
      evaluateByokAccess({ tier: "scale", isDemo: false, isLocalZeroKeyMode: false }),
    ).toEqual({ allowed: true, tier: "scale", requiredTier: "scale" });

    expect(
      evaluateByokAccess({ tier: "free", isDemo: true, isLocalZeroKeyMode: false }),
    ).toEqual({ allowed: true, tier: "free", requiredTier: "scale" });

    expect(
      evaluateByokAccess({ tier: "free", isDemo: false, isLocalZeroKeyMode: true }),
    ).toEqual({ allowed: true, tier: "free", requiredTier: "scale" });
  });
});

describe("BYOK encrypted key vault", () => {
  test("encrypts, stores, lists masked status without leaking raw keys, rotates, and deletes", () => {
    const cipher = createTestAesCipher("test-master-key-for-byok-vault-32chars");
    const { repo, rawRecords } = createInMemoryConnectionRepo();
    const vault = createByokKeyVault({ cipher, repo });

    const initial = vault.list("usr_scale_1");
    expect(initial).toEqual([
      { provider: "openrouter", connected: false, accountLabel: null, updatedAt: null },
      { provider: "anthropic", connected: false, accountLabel: null, updatedAt: null },
      { provider: "openai", connected: false, accountLabel: null, updatedAt: null },
      { provider: "gemini", connected: false, accountLabel: null, updatedAt: null },
    ]);

    const rawSecretValue = "sk-or-v1-super-private-key-value-9988";
    const saved = vault.upsert({
      userId: "usr_scale_1",
      provider: "openrouter",
      apiKey: rawSecretValue,
      label: "Team OpenRouter",
      now: 1_764_900_000_000,
    });

    expect(saved.provider).toEqual({
      provider: "openrouter",
      connected: true,
      accountLabel: "Team OpenRouter (sk-o...9988)",
      updatedAt: 1_764_900_000_000,
    });

    const serializedResponse = JSON.stringify(saved);
    expect(serializedResponse).not.toContain(rawSecretValue);
    expect(serializedResponse).not.toContain("v1:");

    const storedRecord = rawRecords.get("usr_scale_1:byok_openrouter");
    expect(storedRecord).toBeDefined();
    expect(storedRecord?.credentialsEnc).toMatch(/^v1:/);
    expect(storedRecord?.credentialsEnc).not.toContain(rawSecretValue);

    expect(vault.decryptApiKey("usr_scale_1", "openrouter")).toBe(rawSecretValue);
    expect(vault.decryptApiKey("usr_other_user", "openrouter")).toBeNull();

    const rotatedKey = "sk-or-v1-rotated-production-key-4455";
    const rotated = vault.upsert({
      userId: "usr_scale_1",
      provider: "openrouter",
      apiKey: rotatedKey,
      now: 1_764_900_050_000,
    });
    expect(rotated.provider.accountLabel).toBe("sk-o...4455");
    expect(rotated.provider.updatedAt).toBe(1_764_900_050_000);
    expect(vault.decryptApiKey("usr_scale_1", "openrouter")).toBe(rotatedKey);

    expect(() =>
      vault.upsert({
        userId: "usr_scale_1",
        provider: "anthropic",
        apiKey: "bad key",
      }),
    ).toThrow(CloudIntegrationError);

    const removed = vault.remove("usr_scale_1", "openrouter");
    expect(removed.disconnected).toBe(true);
    expect(removed.providers.find((item) => item.provider === "openrouter")).toEqual({
      provider: "openrouter",
      connected: false,
      accountLabel: null,
      updatedAt: null,
    });
    expect(vault.decryptApiKey("usr_scale_1", "openrouter")).toBeNull();
  });
});
