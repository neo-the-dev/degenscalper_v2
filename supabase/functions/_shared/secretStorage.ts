import { decodeBase64, encodeBase64 } from "jsr:@std/encoding@1/base64";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SECRET_STORAGE_VERSION = 1;
const SECRET_STORAGE_PREFIX = `enc:v${SECRET_STORAGE_VERSION}:`;
const MASTER_KEY_ENV_NAMES = [
  "BOT_SECRET_STORAGE_KEY",
  "BOT_WALLET_MASTER_KEY",
  "WALLET_ENCRYPTION_MASTER_KEY",
];

interface SecretEnvelope {
  version: number;
  iv: string;
  ciphertext: string;
}

function toBase64(value: Uint8Array): string {
  return encodeBase64(value);
}

function fromBase64(value: string): Uint8Array {
  return decodeBase64(value);
}

function getMasterKeyBytes(): Uint8Array {
  for (const envName of MASTER_KEY_ENV_NAMES) {
    const rawValue = String(Deno.env.get(envName) || "").trim();
    if (!rawValue) continue;

    const keyBytes = rawValue.startsWith("base64:")
      ? fromBase64(rawValue.slice("base64:".length))
      : encoder.encode(rawValue);

    if (keyBytes.length < 32) {
      throw new Error(
        `${envName} must be at least 32 bytes long (plain text or base64:<value>).`,
      );
    }

    return keyBytes;
  }

  throw new Error(
    `Missing secret storage master key. Set one of: ${MASTER_KEY_ENV_NAMES.join(", ")}`,
  );
}

function buildContext(scope: string, userId: string, label: string): Uint8Array {
  return encoder.encode(
    `secret-storage:v${SECRET_STORAGE_VERSION}:${scope}:${userId}:${label}`,
  );
}

async function deriveScopedKey(scope: string, userId: string): Promise<CryptoKey> {
  const masterKey = await crypto.subtle.importKey(
    "raw",
    getMasterKeyBytes(),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const derivedBytes = await crypto.subtle.sign(
    "HMAC",
    masterKey,
    encoder.encode(`secret-storage:v${SECRET_STORAGE_VERSION}:key:${scope}:${userId}`),
  );

  return await crypto.subtle.importKey(
    "raw",
    derivedBytes,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function isEncryptedSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(SECRET_STORAGE_PREFIX);
}

export async function encryptUserScopedSecret(
  userId: string,
  scope: string,
  plaintext: string,
  label = scope,
): Promise<string> {
  const normalized = String(plaintext || "");
  if (!normalized) {
    return "";
  }

  const key = await deriveScopedKey(scope, userId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: buildContext(scope, userId, label),
    },
    key,
    encoder.encode(normalized),
  );

  const envelope: SecretEnvelope = {
    version: SECRET_STORAGE_VERSION,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };

  return `${SECRET_STORAGE_PREFIX}${toBase64(encoder.encode(JSON.stringify(envelope)))}`;
}

export async function decryptUserScopedSecret(
  userId: string,
  scope: string,
  storedValue: unknown,
  label = scope,
): Promise<string | null> {
  if (storedValue === null || storedValue === undefined) {
    return null;
  }

  const normalized = String(storedValue);
  if (!normalized) {
    return null;
  }

  if (!isEncryptedSecret(normalized)) {
    return normalized;
  }

  const encodedEnvelope = normalized.slice(SECRET_STORAGE_PREFIX.length);
  let envelope: SecretEnvelope;
  try {
    envelope = JSON.parse(decoder.decode(fromBase64(encodedEnvelope)));
  } catch {
    throw new Error("Stored secret payload is invalid.");
  }

  if (
    !envelope ||
    envelope.version !== SECRET_STORAGE_VERSION ||
    !envelope.iv ||
    !envelope.ciphertext
  ) {
    throw new Error("Stored secret payload version is unsupported.");
  }

  const key = await deriveScopedKey(scope, userId);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(envelope.iv),
      additionalData: buildContext(scope, userId, label),
    },
    key,
    fromBase64(envelope.ciphertext),
  );

  return decoder.decode(plaintext);
}
