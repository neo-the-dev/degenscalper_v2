import { decodeBase64, encodeBase64 } from "jsr:@std/encoding@1/base64";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const MASTER_KEY_ENV_NAMES = [
  "BOT_WALLET_MASTER_KEY",
  "WALLET_ENCRYPTION_MASTER_KEY",
];

export const WALLET_VAULT_VERSION = 2;
export const WALLET_PASSWORD_MIN_LENGTH = 12;
export const WALLET_PASSWORD_KDF_ITERATIONS = 210_000;

interface AesEnvelope {
  iv: string;
  ciphertext: string;
}

interface UserLayerEnvelope extends AesEnvelope {
  passwordOneSalt: string;
  passwordTwoSalt: string;
  iterations: number;
}

interface BotLayerEnvelope extends AesEnvelope {
  context: string;
}

export interface WalletVaultPayload {
  version: number;
  walletAddress: string;
  createdAt: string;
  userLayer: UserLayerEnvelope;
  botLayer: BotLayerEnvelope;
}

function getAad(scope: "bot" | "user", userId: string, walletAddress: string): Uint8Array {
  return encoder.encode(
    `wallet-vault:v${WALLET_VAULT_VERSION}:${scope}:${userId}:${walletAddress.toLowerCase()}`,
  );
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return result;
}

function toBase64(value: Uint8Array): string {
  return encodeBase64(value);
}

function fromBase64(value: string): Uint8Array {
  return decodeBase64(value);
}

function getMasterKeyBytes(): Uint8Array {
  for (const envName of MASTER_KEY_ENV_NAMES) {
    const value = (Deno.env.get(envName) || "").trim();
    if (!value) continue;

    const raw = value.startsWith("base64:")
      ? fromBase64(value.slice("base64:".length))
      : encoder.encode(value);

    if (raw.length < 32) {
      throw new Error(
        `${envName} must be at least 32 bytes long (plain text or base64:<value>).`,
      );
    }

    return raw;
  }

  throw new Error(
    `Missing wallet vault secret. Set one of: ${MASTER_KEY_ENV_NAMES.join(", ")}`,
  );
}

function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

export function validateWalletPasswords(passwordOne: string, passwordTwo: string): void {
  if (!passwordOne || !passwordTwo) {
    throw new Error("Both wallet passwords are required.");
  }

  if (passwordOne.length < WALLET_PASSWORD_MIN_LENGTH) {
    throw new Error(
      `Wallet password one must be at least ${WALLET_PASSWORD_MIN_LENGTH} characters.`,
    );
  }

  if (passwordTwo.length < WALLET_PASSWORD_MIN_LENGTH) {
    throw new Error(
      `Wallet password two must be at least ${WALLET_PASSWORD_MIN_LENGTH} characters.`,
    );
  }

  if (normalizePassword(passwordOne) === normalizePassword(passwordTwo)) {
    throw new Error("Wallet password one and wallet password two must be different.");
  }
}

export function normalizePrivateKey(privateKey: string): string {
  const normalized = String(privateKey || "").trim();
  if (!normalized) {
    throw new Error("Missing private key.");
  }

  return normalized.startsWith("0x") ? normalized : `0x${normalized}`;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function derivePasswordBits(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(normalizePassword(password)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: WALLET_PASSWORD_KDF_ITERATIONS,
      salt,
    },
    material,
    256,
  );

  return new Uint8Array(bits);
}

async function deriveUserKey(
  passwordOne: string,
  passwordTwo: string,
  passwordOneSalt: Uint8Array,
  passwordTwoSalt: Uint8Array,
): Promise<CryptoKey> {
  const [passwordOneBits, passwordTwoBits] = await Promise.all([
    derivePasswordBits(passwordOne, passwordOneSalt),
    derivePasswordBits(passwordTwo, passwordTwoSalt),
  ]);

  const combined = await crypto.subtle.digest(
    "SHA-256",
    concatBytes(passwordOneBits, passwordTwoBits),
  );

  return await crypto.subtle.importKey(
    "raw",
    combined,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveBotKey(userId: string, walletAddress: string): Promise<CryptoKey> {
  const masterKey = await crypto.subtle.importKey(
    "raw",
    getMasterKeyBytes(),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const context = encoder.encode(
    `wallet-vault:v${WALLET_VAULT_VERSION}:bot-key:${userId}:${walletAddress.toLowerCase()}`,
  );
  const derivedBytes = await crypto.subtle.sign("HMAC", masterKey, context);

  return await crypto.subtle.importKey(
    "raw",
    derivedBytes,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptString(
  plaintext: string,
  key: CryptoKey,
  additionalData: Uint8Array,
): Promise<AesEnvelope> {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData,
    },
    key,
    encoder.encode(plaintext),
  );

  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
}

async function decryptString(
  envelope: AesEnvelope,
  key: CryptoKey,
  additionalData: Uint8Array,
): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(envelope.iv),
      additionalData,
    },
    key,
    fromBase64(envelope.ciphertext),
  );

  return decoder.decode(plaintext);
}

export function parseWalletVaultPayload(rawPayload: string): WalletVaultPayload {
  let parsed: WalletVaultPayload;

  try {
    parsed = JSON.parse(rawPayload);
  } catch {
    throw new Error("Wallet vault payload is invalid. Generate a new wallet.");
  }

  if (
    !parsed ||
    parsed.version !== WALLET_VAULT_VERSION ||
    !parsed.walletAddress ||
    !parsed.userLayer ||
    !parsed.botLayer
  ) {
    throw new Error("Wallet vault payload is unsupported. Generate a new wallet.");
  }

  return parsed;
}

export async function createWalletVaultPayload(
  privateKey: string,
  userId: string,
  walletAddress: string,
  passwordOne: string,
  passwordTwo: string,
): Promise<string> {
  validateWalletPasswords(passwordOne, passwordTwo);

  const normalizedPrivateKey = normalizePrivateKey(privateKey);
  const normalizedWalletAddress = walletAddress.toLowerCase();

  const passwordOneSalt = randomBytes(16);
  const passwordTwoSalt = randomBytes(16);

  const [userKey, botKey] = await Promise.all([
    deriveUserKey(passwordOne, passwordTwo, passwordOneSalt, passwordTwoSalt),
    deriveBotKey(userId, normalizedWalletAddress),
  ]);

  const [userLayer, botLayer] = await Promise.all([
    encryptString(
      normalizedPrivateKey,
      userKey,
      getAad("user", userId, normalizedWalletAddress),
    ),
    encryptString(
      normalizedPrivateKey,
      botKey,
      getAad("bot", userId, normalizedWalletAddress),
    ),
  ]);

  const payload: WalletVaultPayload = {
    version: WALLET_VAULT_VERSION,
    walletAddress: normalizedWalletAddress,
    createdAt: new Date().toISOString(),
    userLayer: {
      ...userLayer,
      passwordOneSalt: toBase64(passwordOneSalt),
      passwordTwoSalt: toBase64(passwordTwoSalt),
      iterations: WALLET_PASSWORD_KDF_ITERATIONS,
    },
    botLayer: {
      ...botLayer,
      context: `wallet-vault:v${WALLET_VAULT_VERSION}:bot-key`,
    },
  };

  return JSON.stringify(payload);
}

export async function decryptWalletPrivateKeyForBot(
  rawPayload: string,
  userId: string,
  walletAddress: string,
): Promise<string> {
  const payload = parseWalletVaultPayload(rawPayload);
  const normalizedWalletAddress = walletAddress.toLowerCase();

  if (payload.walletAddress !== normalizedWalletAddress) {
    throw new Error("Wallet vault payload does not match the stored wallet address.");
  }

  const botKey = await deriveBotKey(userId, normalizedWalletAddress);
  return await decryptString(
    payload.botLayer,
    botKey,
    getAad("bot", userId, normalizedWalletAddress),
  );
}

export async function decryptWalletPrivateKeyForUser(
  rawPayload: string,
  userId: string,
  walletAddress: string,
  passwordOne: string,
  passwordTwo: string,
): Promise<string> {
  validateWalletPasswords(passwordOne, passwordTwo);

  const payload = parseWalletVaultPayload(rawPayload);
  const normalizedWalletAddress = walletAddress.toLowerCase();

  if (payload.walletAddress !== normalizedWalletAddress) {
    throw new Error("Wallet vault payload does not match the stored wallet address.");
  }

  try {
    const userKey = await deriveUserKey(
      passwordOne,
      passwordTwo,
      fromBase64(payload.userLayer.passwordOneSalt),
      fromBase64(payload.userLayer.passwordTwoSalt),
    );

    return await decryptString(
      payload.userLayer,
      userKey,
      getAad("user", userId, normalizedWalletAddress),
    );
  } catch {
    throw new Error("Invalid wallet passwords.");
  }
}
