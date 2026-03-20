import { decryptWalletPrivateKeyForBot } from "./walletVault.ts";
import { resolvePolymarketApiBases } from "./managedPolymarketProxy.ts";
import { decryptUserScopedSecret, encryptUserScopedSecret, isEncryptedSecret } from "./secretStorage.ts";

let _ethers: any = null;
async function getEthers() {
  if (!_ethers) {
    _ethers = await import("npm:ethers@5.7.2");
  }
  return _ethers;
}

let _clobSdk: any = null;
async function getClobSdk() {
  if (!_clobSdk) {
    _clobSdk = await import("npm:@polymarket/clob-client@5.8.0");
  }
  return _clobSdk;
}

export const CLOB_API_DEFAULT = "https://clob.polymarket.com";
const GAMMA_API_DEFAULT = "https://gamma-api.polymarket.com";
const DATA_API_DEFAULT = "https://data-api.polymarket.com";
const POLYGON_RPC_ENDPOINTS = [
  "https://polygon.drpc.org",
  "https://rpc.ankr.com/polygon",
  "https://polygon-rpc.com",
  "https://polygon-bor.publicnode.com",
];
const USDC_ADDRESS = "0x2791bca1f2de4661ed88a30c99a7a9449aa84174";
const POLYMARKET_API_CRED_SCOPE = "polymarket-api-cred";
const PROXY_VALIDATION_CACHE_TTL_MS = 5 * 60 * 1000;

export type PolymarketSignatureType = 0 | 1 | 2;

export interface ApiCreds {
  key: string;
  secret: string;
  passphrase: string;
}

export interface PolymarketAccountContext {
  config: any;
  wallet: any;
  clobProxyUrl: string;
  clobApi: string;
  gammaApi: string;
  dataApi: string;
  funderAddress: string;
  usesProxyWallet: boolean;
  signatureType: PolymarketSignatureType;
  walletType: "eoa" | "poly_proxy" | "gnosis_safe";
  tradingEnabled: boolean;
  discoveredProxyWallet: string | null;
  manualFunderConfigured: boolean;
  manualFunderMismatch: boolean;
  funderSource: "wallet" | "manual" | "discovered";
}

export interface AuthenticatedBalanceSnapshot {
  totalBalance: number;
  availableBalance: number;
  lockedInPositions: number;
  unclaimedWinnings: number;
  clobBalance: number;
  onChainUsdc: number;
  allowance: number;
  funderAddress: string;
  walletAddress: string;
  positionsValue: number;
  rawBalance: any;
  rawPositions: any[];
  rawPortfolioValue: any;
}

interface PortfolioSnapshot {
  lockedInPositions: number;
  unclaimedWinnings: number;
  rawPositions: any[];
  rawPortfolioValue: any;
}

function normalizePrivateKey(privateKey: string): string {
  return privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`;
}

function parseNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : parseFloat(String(value ?? "0"));
  return Number.isFinite(parsed) ? parsed : 0;
}

function getCredentialsConfig(config: any): any {
  return config?.config_data?.credentials || {};
}

function normalizeUrl(value: unknown): string {
  return String(value || "").trim().replace(/\/+$/, "");
}

function isEvmAddress(value: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(String(value || "").trim());
}

function parseExplicitSignatureType(config: any): PolymarketSignatureType | null {
  const credentials = getCredentialsConfig(config);
  const rawCandidates = [
    credentials.signature_type,
    credentials.signatureType,
    credentials.proxy_wallet_type,
    credentials.proxyWalletType,
  ];

  for (const raw of rawCandidates) {
    if (raw === undefined || raw === null || raw === "") continue;

    if (typeof raw === "number" && [0, 1, 2].includes(raw)) {
      return raw as PolymarketSignatureType;
    }

    const normalized = String(raw).trim().toLowerCase();
    if (normalized === "0" || normalized === "eoa") return 0;
    if (normalized === "1" || normalized === "poly_proxy" || normalized === "proxy") return 1;
    if (
      normalized === "2" ||
      normalized === "gnosis_safe" ||
      normalized === "poly_gnosis_safe" ||
      normalized === "safe"
    ) {
      return 2;
    }
  }

  if (typeof credentials.gnosis_safe_proxy === "boolean") {
    return credentials.gnosis_safe_proxy ? 2 : null;
  }

  return null;
}

function resolveSignatureType(
  config: any,
  walletAddress: string,
  funderAddress: string,
): PolymarketSignatureType {
  const explicit = parseExplicitSignatureType(config);
  if (explicit !== null) {
    return explicit;
  }

  if (!funderAddress || funderAddress.toLowerCase() === walletAddress.toLowerCase()) {
    return 0;
  }

  // When Polymarket resolves a separate profile/funder wallet for an EOA, the default
  // integration path is the standard Polymarket proxy wallet flow unless the user explicitly
  // configured a Safe signature type above.
  return 1;
}

function walletTypeFromSignatureType(
  signatureType: PolymarketSignatureType,
): "eoa" | "poly_proxy" | "gnosis_safe" {
  if (signatureType === 1) return "poly_proxy";
  if (signatureType === 2) return "gnosis_safe";
  return "eoa";
}

function getManualFunder(config: any): string {
  const topLevel = String(config?.poly_funder || "").trim();
  if (topLevel) return topLevel;

  const credentials = getCredentialsConfig(config);
  const nested = String(credentials.poly_funder || "").trim();
  return nested;
}

function normalizeAddress(value: string | null | undefined): string {
  return String(value || "").trim().toLowerCase();
}

async function fetchPublicProfile(address: string, gammaApi: string): Promise<any | null> {
  try {
    const response = await fetch(
      `${gammaApi}/public-profile?address=${encodeURIComponent(address)}`,
      {
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache",
        },
      },
    );

    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function resolvePrivateKey(supabase: any, userId: string): Promise<string> {
  const { data: walletData, error: walletError } = await supabase
    .from("user_wallets")
    .select("encrypted_private_key, wallet_address")
    .eq("user_id", userId)
    .maybeSingle();

  if (walletError) {
    throw new Error(`Failed to load secure wallet vault: ${walletError.message}`);
  }

  if (!walletData?.encrypted_private_key || !walletData?.wallet_address) {
    throw new Error("No secure wallet private key found. Generate a new wallet in the Wallet tab.");
  }

  let privateKey = "";
  try {
    privateKey = await decryptWalletPrivateKeyForBot(
      walletData.encrypted_private_key,
      userId,
      walletData.wallet_address,
    );
  } catch (error: any) {
    throw new Error(
      error?.message?.includes("retired")
        ? error.message
        : "Secure wallet vault could not be decrypted. Generate a new wallet in the Wallet tab.",
    );
  }

  return normalizePrivateKey(privateKey);
}

export async function loadPolymarketAccountContext(
  supabase: any,
  userId: string,
  options: { persistResolvedFunder?: boolean } = {},
): Promise<PolymarketAccountContext> {
  const { data: config } = await supabase
    .from("trading_configs")
    .select("poly_funder, config_data, poly_api_key, poly_api_secret, poly_api_passphrase")
    .eq("user_id", userId)
    .maybeSingle();

  const privateKey = await resolvePrivateKey(supabase, userId);
  const ethers = await getEthers();
  const wallet = new ethers.Wallet(privateKey);

  const executionConfig = config?.config_data?.execution || {};
  const { clobProxyUrl, clobApi, gammaApi, dataApi } = resolvePolymarketApiBases(
    executionConfig,
    {
      clobApi: CLOB_API_DEFAULT,
      gammaApi: GAMMA_API_DEFAULT,
      dataApi: DATA_API_DEFAULT,
    },
  );

  const manualFunder = getManualFunder(config);
  const hasValidManualFunder = isEvmAddress(manualFunder);
  const manualFunderConfigured = hasValidManualFunder &&
    manualFunder.toLowerCase() !== wallet.address.toLowerCase();
  let funderAddress = wallet.address;
  let discoveredProxyWallet: string | null = null;

  const profile = await fetchPublicProfile(wallet.address, gammaApi);
  const discovered = String(
    profile?.proxyWallet ||
      profile?.proxy_wallet ||
      profile?.proxyAddress ||
      profile?.proxy_address ||
      "",
  ).trim();

  if (isEvmAddress(discovered) && discovered.toLowerCase() !== wallet.address.toLowerCase()) {
    discoveredProxyWallet = discovered;
  }

  const manualFunderMismatch = manualFunderConfigured &&
    !!discoveredProxyWallet &&
    normalizeAddress(manualFunder) !== normalizeAddress(discoveredProxyWallet);

  let funderSource: "wallet" | "manual" | "discovered" = "wallet";
  if (discoveredProxyWallet) {
    funderAddress = discoveredProxyWallet;
    funderSource = "discovered";
  } else if (manualFunderConfigured) {
    funderAddress = manualFunder;
    funderSource = "manual";
  }

  const usesProxyWallet = isEvmAddress(funderAddress) &&
    funderAddress.toLowerCase() !== wallet.address.toLowerCase();
  const tradingEnabled = manualFunderConfigured || usesProxyWallet;
  const signatureType = resolveSignatureType(config, wallet.address, funderAddress);

  if (
    options.persistResolvedFunder &&
    usesProxyWallet &&
    funderAddress.toLowerCase() !== String(config?.poly_funder || "").trim().toLowerCase()
  ) {
    await supabase
      .from("trading_configs")
      .update({ poly_funder: funderAddress })
      .eq("user_id", userId);
  }

  return {
    config,
    wallet,
    clobProxyUrl,
    clobApi,
    gammaApi,
    dataApi,
    funderAddress,
    usesProxyWallet,
    signatureType,
    walletType: walletTypeFromSignatureType(signatureType),
    tradingEnabled,
    discoveredProxyWallet,
    manualFunderConfigured,
    manualFunderMismatch,
    funderSource,
  };
}

function getTradingEnablementError(context: PolymarketAccountContext): string {
  if (context.manualFunderMismatch && context.discoveredProxyWallet) {
    return `Configured Polymarket funder does not match the proxy wallet detected for this wallet. Using discovered proxy wallet ${context.discoveredProxyWallet} instead. Refresh trading access and verify your saved funder configuration.`;
  }

  if (
    context.manualFunderConfigured === false &&
    context.funderAddress.toLowerCase() === context.wallet.address.toLowerCase()
  ) {
    return "Trading is not enabled for this wallet on Polymarket yet. Import the generated wallet into Polymarket, open Settings, click Enable Trading, then try Fetch Trading Access again.";
  }

  return "Trading access is not ready yet. Confirm the configured Polymarket funder or proxy wallet is correct, then try again.";
}

export async function ensureTradingEnabledForApiAccess(
  supabase: any,
  userId: string,
  context: PolymarketAccountContext,
): Promise<void> {
  if (context.tradingEnabled) {
    return;
  }

  await clearApiCreds(supabase, userId);
  throw new Error(getTradingEnablementError(context));
}

export async function createPolymarketClobClient(
  context: PolymarketAccountContext,
  creds?: ApiCreds,
): Promise<{ client: any; sdk: any }> {
  const sdk = await getClobSdk();
  const client = new sdk.ClobClient(
    context.clobApi,
    sdk.Chain.POLYGON,
    context.wallet,
    creds,
    context.signatureType,
    context.usesProxyWallet ? context.funderAddress : undefined,
    undefined,
    true,
  );

  return { client, sdk };
}

async function persistEncryptedApiCreds(
  supabase: any,
  userId: string,
  creds: ApiCreds,
  config?: any,
): Promise<void> {
  const [encryptedKey, encryptedSecret, encryptedPassphrase] = await Promise.all([
    encryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, creds.key, "polymarket-api-key"),
    encryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, creds.secret, "polymarket-api-secret"),
    encryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, creds.passphrase, "polymarket-api-passphrase"),
  ]);

  await supabase
    .from("trading_configs")
    .update({
      poly_api_key: encryptedKey,
      poly_api_secret: encryptedSecret,
      poly_api_passphrase: encryptedPassphrase,
    })
    .eq("user_id", userId);

  if (config) {
    config.poly_api_key = encryptedKey;
    config.poly_api_secret = encryptedSecret;
    config.poly_api_passphrase = encryptedPassphrase;
  }
}

async function loadCachedApiCreds(
  supabase: any,
  userId: string,
  config: any,
): Promise<ApiCreds | null> {
  if (!(config?.poly_api_key && config?.poly_api_secret && config?.poly_api_passphrase)) {
    return null;
  }

  const [key, secret, passphrase] = await Promise.all([
    decryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, config.poly_api_key, "polymarket-api-key"),
    decryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, config.poly_api_secret, "polymarket-api-secret"),
    decryptUserScopedSecret(userId, POLYMARKET_API_CRED_SCOPE, config.poly_api_passphrase, "polymarket-api-passphrase"),
  ]);

  if (!(key && secret && passphrase)) {
    return null;
  }

  const needsMigration = !isEncryptedSecret(config.poly_api_key) ||
    !isEncryptedSecret(config.poly_api_secret) ||
    !isEncryptedSecret(config.poly_api_passphrase);

  const creds = { key, secret, passphrase };
  if (needsMigration) {
    await persistEncryptedApiCreds(supabase, userId, creds, config);
  }

  return creds;
}

export async function clearApiCreds(supabase: any, userId: string): Promise<void> {
  await supabase
    .from("trading_configs")
    .update({
      poly_api_key: null,
      poly_api_secret: null,
      poly_api_passphrase: null,
    })
    .eq("user_id", userId);
}

export async function deriveAndPersistApiCreds(
  supabase: any,
  userId: string,
  context: PolymarketAccountContext,
): Promise<ApiCreds> {
  await ensureTradingEnabledForApiAccess(supabase, userId, context);
  const { client } = await createPolymarketClobClient(context);
  const creds = await client.createOrDeriveApiKey();

  await persistEncryptedApiCreds(supabase, userId, creds, context.config);

  return creds;
}

export async function loadOrCreateApiCreds(
  supabase: any,
  userId: string,
  context: PolymarketAccountContext,
  options: { forceFresh?: boolean } = {},
): Promise<ApiCreds> {
  await ensureTradingEnabledForApiAccess(supabase, userId, context);

  if (!options.forceFresh) {
    const cached = await loadCachedApiCreds(supabase, userId, context.config);
    if (cached) {
      return cached;
    }
  }

  return await deriveAndPersistApiCreds(supabase, userId, context);
}

async function fetchOnChainUsdcBalance(address: string): Promise<number> {
  const paddedAddr = address.toLowerCase().replace("0x", "").padStart(64, "0");
  const callData = `0x70a08231000000000000000000000000${paddedAddr}`;

  for (const rpc of POLYGON_RPC_ENDPOINTS) {
    try {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [{ to: USDC_ADDRESS, data: callData }, "latest"],
        }),
      });

      if (!response.ok) continue;

      const data = await response.json();
      if (data?.result && data.result !== "0x") {
        return parseInt(data.result, 16) / 1e6;
      }
    } catch {
      // Try the next RPC.
    }
  }

  return 0;
}

async function fetchPortfolioSnapshot(address: string, dataApi: string): Promise<PortfolioSnapshot> {
  const result: PortfolioSnapshot = {
    lockedInPositions: 0,
    unclaimedWinnings: 0,
    rawPositions: [],
    rawPortfolioValue: null,
  };
  let positionsLoaded = false;

  try {
    const positionsResp = await fetch(`${dataApi}/positions?user=${encodeURIComponent(address)}`, {
      headers: { Accept: "application/json" },
    });

    if (positionsResp.ok) {
      const rawPositions = await positionsResp.json();
      if (Array.isArray(rawPositions)) {
        positionsLoaded = true;
        result.rawPositions = rawPositions;
        result.lockedInPositions = rawPositions.reduce((sum: number, position: any) => {
          const value = parseNumber(position?.value ?? position?.amount ?? position?.size);
          return sum + value;
        }, 0);
        result.unclaimedWinnings = rawPositions.reduce((sum: number, position: any) => {
          const outcome = String(position?.outcome || "").toUpperCase();
          const isClaimable = Boolean(position?.claimable) || outcome === "WON";
          if (!isClaimable) return sum;
          return sum + parseNumber(position?.value ?? position?.amount ?? position?.size);
        }, 0);
      }
    }
  } catch {
    // Keep zero values and fall back to the portfolio-value endpoint below.
  }

  try {
    const valueResp = await fetch(`${dataApi}/value?user=${encodeURIComponent(address)}`, {
      headers: { Accept: "application/json" },
    });

    if (valueResp.ok) {
      const rawValue = await valueResp.json();
      result.rawPortfolioValue = rawValue;

      const fallbackValue = Array.isArray(rawValue) && rawValue.length > 0
        ? parseNumber(rawValue[0]?.value)
        : parseNumber(rawValue?.value);

      if (!positionsLoaded || result.lockedInPositions <= 0) {
        result.lockedInPositions = Math.max(result.lockedInPositions, fallbackValue);
      }
    }
  } catch {
    // Keep the positions-derived total if the value endpoint fails.
  }

  return result;
}

function looksLikeAuthError(message: string): boolean {
  const lowered = message.toLowerCase();
  return lowered.includes("401") ||
    lowered.includes("unauthorized") ||
    lowered.includes("invalid api key") ||
    lowered.includes("api key") ||
    lowered.includes("signature");
}

export async function fetchAuthenticatedBalanceSnapshot(
  supabase: any,
  userId: string,
  context: PolymarketAccountContext,
  options: { forceFreshCreds?: boolean } = {},
): Promise<AuthenticatedBalanceSnapshot> {
  const creds = await loadOrCreateApiCreds(supabase, userId, context, {
    forceFresh: options.forceFreshCreds,
  });
  const { client, sdk } = await createPolymarketClobClient(context, creds);

  try {
    const rawBalance = await client.getBalanceAllowance({
      asset_type: sdk.AssetType.COLLATERAL,
    });
    const clobBalance = parseNumber(rawBalance?.balance);
    const allowance = parseNumber(rawBalance?.allowance);
    const onChainUsdc = await fetchOnChainUsdcBalance(context.funderAddress);
    const portfolio = await fetchPortfolioSnapshot(context.funderAddress, context.dataApi);

    // The authenticated balance call already reflects the funder wallet's spendable collateral.
    const availableBalance = Math.max(0, Math.max(clobBalance, onChainUsdc));
    const lockedInPositions = Math.max(0, portfolio.lockedInPositions);
    const totalBalance = availableBalance + lockedInPositions;

    return {
      totalBalance,
      availableBalance,
      lockedInPositions,
      unclaimedWinnings: Math.max(0, portfolio.unclaimedWinnings),
      clobBalance,
      onChainUsdc,
      allowance,
      funderAddress: context.funderAddress,
      walletAddress: context.wallet.address,
      positionsValue: lockedInPositions,
      rawBalance,
      rawPositions: portfolio.rawPositions,
      rawPortfolioValue: portfolio.rawPortfolioValue,
    };
  } catch (error: any) {
    if (!options.forceFreshCreds && looksLikeAuthError(error?.message || "")) {
      await clearApiCreds(supabase, userId);
      return await fetchAuthenticatedBalanceSnapshot(supabase, userId, context, {
        forceFreshCreds: true,
      });
    }

    throw error;
  }
}

async function rawHttpRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = parsed.port ? parseInt(parsed.port) : (parsed.protocol === "https:" ? 443 : 80);
  const path = parsed.pathname + parsed.search;
  const isHttps = parsed.protocol === "https:";

  const headerLines: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    headerLines.push(`${key}: ${value}`);
  }

  if (body) {
    const bodyBytes = new TextEncoder().encode(body);
    headerLines.push(`Content-Length: ${bodyBytes.length}`);
    if (!headers["Content-Type"]) {
      headerLines.push("Content-Type: application/json");
    }
  } else if (method === "POST" || method === "PUT" || method === "PATCH") {
    headerLines.push("Content-Length: 0");
  }

  headerLines.push("Connection: close");

  const requestString = [
    `${method} ${path} HTTP/1.1`,
    `Host: ${host}`,
    ...headerLines,
    "",
    body || "",
  ].join("\r\n");

  const requestBytes = new TextEncoder().encode(requestString);

  let conn: Deno.TlsConn | Deno.TcpConn;
  if (isHttps) {
    conn = await Deno.connectTls({ hostname: host, port });
  } else {
    conn = await Deno.connect({ hostname: host, port });
  }

  try {
    let written = 0;
    while (written < requestBytes.length) {
      written += await conn.write(requestBytes.subarray(written));
    }

    const chunks: Uint8Array[] = [];
    const buffer = new Uint8Array(8192);
    let totalLength = 0;

    while (true) {
      const size = await conn.read(buffer);
      if (size === null || size === 0) break;
      const chunk = new Uint8Array(size);
      chunk.set(buffer.subarray(0, size));
      chunks.push(chunk);
      totalLength += size;
    }

    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const raw = new TextDecoder().decode(merged);
    const headerEnd = raw.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      return { status: 0, body: raw };
    }

    const headerSection = raw.slice(0, headerEnd);
    const statusMatch = headerSection.match(/^HTTP\/[\d.]+ (\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : 0;
    let responseBody = raw.slice(headerEnd + 4);

    if (headerSection.toLowerCase().includes("transfer-encoding: chunked")) {
      let decoded = "";
      let remaining = responseBody;
      while (remaining.length > 0) {
        const lineEnd = remaining.indexOf("\r\n");
        if (lineEnd === -1) break;
        const chunkSize = parseInt(remaining.slice(0, lineEnd), 16);
        if (Number.isNaN(chunkSize) || chunkSize === 0) break;
        decoded += remaining.slice(lineEnd + 2, lineEnd + 2 + chunkSize);
        remaining = remaining.slice(lineEnd + 2 + chunkSize + 2);
      }
      responseBody = decoded;
    }

    return { status, body: responseBody };
  } finally {
    try {
      conn.close();
    } catch {
      // Ignore connection-close failures.
    }
  }
}

const proxyValidationCache = new Map<string, { ok: boolean; error?: string; checkedAt: number }>();

export async function validateProxyHeaders(proxyUrl: string): Promise<{ ok: boolean; error?: string }> {
  const cached = proxyValidationCache.get(proxyUrl);
  if (cached && (Date.now() - cached.checkedAt) < PROXY_VALIDATION_CACHE_TTL_MS) {
    return { ok: cached.ok, error: cached.error };
  }

  try {
    const timeResp = await rawHttpRequest(`${proxyUrl}/time`, "GET", { Accept: "*/*" });
    if (timeResp.status !== 200) {
      const result = {
        ok: false,
        error: `Proxy ${proxyUrl} is not reachable or not forwarding to Polymarket (status: ${timeResp.status})`,
        checkedAt: Date.now(),
      };
      proxyValidationCache.set(proxyUrl, result);
      return { ok: result.ok, error: result.error };
    }

    const authResp = await rawHttpRequest(`${proxyUrl}/auth/api-keys`, "GET", {
      POLY_ADDRESS: "0x0000000000000000000000000000000000000000",
      POLY_SIGNATURE: "dGVzdA==",
      POLY_TIMESTAMP: Math.floor(Date.now() / 1000).toString(),
      POLY_API_KEY: "00000000-0000-0000-0000-000000000000",
      POLY_PASSPHRASE: "test",
      Accept: "*/*",
      "Content-Type": "application/json",
    });

    if (authResp.status === 401 && authResp.body.includes("Invalid api key")) {
      const result = { ok: true, checkedAt: Date.now() };
      proxyValidationCache.set(proxyUrl, result);
      return { ok: result.ok };
    }

    const result = {
      ok: false,
      error: authResp.status === 400 || authResp.status === 401
        ? `Proxy ${proxyUrl} appears to be stripping POLY_ authentication headers. If you use nginx, enable "underscores_in_headers on;" and reload it.`
        : `Proxy ${proxyUrl} returned an unexpected auth test response (${authResp.status}). Check that it forwards /auth/* requests and preserves POLY_ headers.`,
      checkedAt: Date.now(),
    };
    proxyValidationCache.set(proxyUrl, result);
    return { ok: result.ok, error: result.error };
  } catch (error: any) {
    const result = {
      ok: false,
      error: `Proxy validation failed for ${proxyUrl}: ${error.message}`,
      checkedAt: Date.now(),
    };
    proxyValidationCache.set(proxyUrl, result);
    return { ok: result.ok, error: result.error };
  }
}
