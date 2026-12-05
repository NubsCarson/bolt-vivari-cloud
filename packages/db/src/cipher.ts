import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export interface FieldCipher {
  encrypt(plaintext: string, purpose: string): string;
  decrypt(ciphertext: string, purpose: string): string;
}

const CIPHER_VERSION = "v1";
const HKDF_SALT = Buffer.from("bolt-vivari-cloud-field-cipher-v1", "utf8");
const IV_BYTE_LENGTH = 12;
const KEY_BYTE_LENGTH = 32;

function deriveKey(masterKey: string, purpose: string): Buffer {
  const derived = hkdfSync(
    "sha256",
    Buffer.from(masterKey, "utf8"),
    HKDF_SALT,
    Buffer.from(`purpose:${purpose}`, "utf8"),
    KEY_BYTE_LENGTH,
  );
  return Buffer.from(derived);
}

export function createFieldCipher(masterKey: string): FieldCipher {
  if (masterKey.trim().length < 16) {
    throw new Error("Master encryption key must be at least 16 characters");
  }
  return {
    encrypt(plaintext: string, purpose: string): string {
      const key = deriveKey(masterKey, purpose);
      const iv = randomBytes(IV_BYTE_LENGTH);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(purpose, "utf8"));
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${CIPHER_VERSION}:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
    },
    decrypt(ciphertext: string, purpose: string): string {
      const parts = ciphertext.split(":");
      if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
        throw new Error("Unsupported encrypted payload format");
      }
      const iv = Buffer.from(parts[1] ?? "", "base64url");
      const tag = Buffer.from(parts[2] ?? "", "base64url");
      const data = Buffer.from(parts[3] ?? "", "base64url");
      const key = deriveKey(masterKey, purpose);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(purpose, "utf8"));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(data), decipher.final()]);
      return plain.toString("utf8");
    },
  };
}
