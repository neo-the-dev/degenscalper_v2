import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { jsonResponse, requireAuthenticatedUser, requireInternalScheduler } from "../_shared/auth.ts";
import { refreshLiveMarketDataForSessions } from "../live-market-worker/index.ts";
import {
  evaluateCanaryCandidate,
  evaluateLiveSideEffectGuard,
  getRuntimeModeLabel,
  resolveRuntimeMode,
  type RuntimeMode,
} from "../_shared/runtimeMode.ts";
import {
  clearApiCreds,
  createPolymarketClobClient,
  fetchAuthenticatedBalanceSnapshot,
  loadOrCreateApiCreds,
  loadPolymarketAccountContext,
  validateProxyHeaders as validateProxyHeadersShared,
} from "../_shared/polymarket.ts";
import { loadDiscordWebhookConfig, sendDiscordWebhookMessage } from "../_shared/discordWebhooks.ts";
import { canAccessProtectedRuntimeModes, getProtectedRuntimeAccessMessage, isProtectedRuntimeMode } from "../_shared/runtimeModeAccess.ts";

let _ethers: any = null;
async function getEthers() {
  if (!_ethers) {
    _ethers = await import("npm:ethers@5.7.2");
  }
  return _ethers;
}

let _base64: { encode: (data: Uint8Array) => string; decode: (data: string) => Uint8Array } | null = null;
async function getBase64() {
  if (!_base64) {
    const mod = await import("jsr:@std/encoding@1/base64");
    _base64 = { encode: mod.encodeBase64, decode: mod.decodeBase64 };
  }
  return _base64;
}

async function filterAuthorizedRuntimeSessions(
  supabase: any,
  sessions: Array<{ id: string; user_id: string; runtime_mode?: RuntimeMode | null; config_snapshot?: any }>,
): Promise<Array<{ id: string; user_id: string; runtime_mode?: RuntimeMode | null; config_snapshot?: any }>> {
  const protectedSessions = sessions.filter((session) =>
    isProtectedRuntimeMode((session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || null) as RuntimeMode | null)
  );

  if (protectedSessions.length === 0) {
    return sessions;
  }

  const uniqueUserIds = [...new Set(protectedSessions.map((session) => session.user_id))];
  const { data: users } = await supabase
    .from("users")
    .select("id, email, username")
    .in("id", uniqueUserIds);

  const userMap = new Map((users || []).map((user: any) => [user.id, user]));
  const deniedSessions = protectedSessions.filter((session) => {
    const user = userMap.get(session.user_id);
    return !canAccessProtectedRuntimeModes({
      email: user?.email,
      username: user?.username,
    });
  });

  if (deniedSessions.length === 0) {
    return sessions;
  }

  const now = new Date().toISOString();
  await supabase
    .from("bot_sessions")
    .update({
      is_active: false,
      stopped_at: now,
    })
    .in("id", deniedSessions.map((session) => session.id));

  await supabase.from("bot_logs").insert(
    deniedSessions.map((session) => {
      const deniedMode = (session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || "dry_run") as RuntimeMode;
      return {
        user_id: session.user_id,
        runtime_mode: deniedMode,
        log_type: "warning",
        message: `[${getRuntimeModeLabel(deniedMode).toUpperCase()}] ${getProtectedRuntimeAccessMessage()} Existing protected runtime session was deactivated automatically.`,
      };
    }),
  );

  const deniedIds = new Set(deniedSessions.map((session) => session.id));
  return sessions.filter((session) => !deniedIds.has(session.id));
}

let _polymarketRelayerSdk: {
  RelayClient: any;
  RelayerTxType: any;
  BuilderConfig: any;
} | null = null;
async function getPolymarketRelayerSdk() {
  if (!_polymarketRelayerSdk) {
    const [relayerMod, signingMod] = await Promise.all([
      import("npm:@polymarket/builder-relayer-client@0.0.8"),
      import("npm:@polymarket/builder-signing-sdk@1.0.0"),
    ]);
    _polymarketRelayerSdk = {
      RelayClient: relayerMod.RelayClient,
      RelayerTxType: relayerMod.RelayerTxType,
      BuilderConfig: signingMod.BuilderConfig,
    };
  }
  return _polymarketRelayerSdk;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Bot-Scheduler-Token",
};

const WEBHOOK_USERNAME = 'DegenScalper Poly Bot';
const WEBHOOK_AVATAR = 'https://files.catbox.moe/lj3rlh.png';
const WEBHOOK_FOOTER = 'DegenScalper by DegenStudios';

const FEE_PERCENTAGE = 0.001;
const DEFAULT_FEE_WALLET = '0xa7876910cF4bB7011bEdf9B21D47184689271313';
const POLYMARKET_RELAYER_URL = (Deno.env.get('POLYMARKET_RELAYER_URL') || 'https://relayer-v2.polymarket.com').replace(/\/+$/, '');
const FEE_TRANSFER_MAX_ATTEMPTS = 3;
const FEE_TRANSFER_RETRY_DELAY_MS = 750;

const BINANCE_SYMBOLS: Record<string, string> = {
  'BTC': 'BTCUSDT',
  'ETH': 'ETHUSDT',
  'SOL': 'SOLUSDT',
  'XRP': 'XRPUSDT',
};

function parseClobTokenIds(rawData: any): string[] {
  if (!rawData?.clobTokenIds) return [];

  const tokenIds = rawData.clobTokenIds;

  if (Array.isArray(tokenIds)) {
    return tokenIds;
  }

  if (typeof tokenIds === 'string') {
    try {
      const parsed = JSON.parse(tokenIds);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
    }
  }

  return [];
}

function getTokenIdForDirection(rawData: any, direction: string): string | null {
  const tokenIds = parseClobTokenIds(rawData);
  if (tokenIds.length < 2) return null;
  return direction === 'UP' ? tokenIds[0] : tokenIds[1];
}

async function fetchLiveCryptoPrice(asset: string): Promise<number | null> {
  const symbol = BINANCE_SYMBOLS[asset.toUpperCase()];
  if (!symbol) return null;

  try {
    const response = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`);
    if (!response.ok) return null;
    const data = await response.json();
    return parseFloat(data.price);
  } catch (error) {
    console.error(`Failed to fetch price for ${asset}:`, error);
    return null;
  }
}

async function fetchPriceAtTimestamp(asset: string, timestampMs: number): Promise<number | null> {
  const symbol = BINANCE_SYMBOLS[asset.toUpperCase()];
  if (!symbol) return null;

  try {
    const response = await fetch(
      `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1m&startTime=${timestampMs}&limit=1`
    );
    if (!response.ok) return null;
    const klines = await response.json();
    if (klines && klines.length > 0 && !klines.code) {
      return parseFloat(klines[0][4]);
    }
  } catch (error) {
    console.error(`Failed to fetch historical price for ${asset} at ${timestampMs}:`, error);
  }

  return null;
}

type FeeType = 'buy' | 'sell' | 'claim';

interface FeeChargeResult {
  feeAmount: number;
  feeId?: string;
  status: 'pending' | 'transferred' | 'failed' | 'skipped' | 'simulated';
  txHash?: string;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFeeWallet(): string {
  const configuredWallet = Deno.env.get('PLATFORM_FEE_WALLET')?.trim();
  if (configuredWallet && /^0x[a-fA-F0-9]{40}$/.test(configuredWallet)) {
    return configuredWallet;
  }

  if (configuredWallet) {
    console.warn(`Invalid PLATFORM_FEE_WALLET "${configuredWallet}", falling back to default fee wallet.`);
  }

  return DEFAULT_FEE_WALLET;
}

function calculateFeeAmount(baseAmount: number): { feeAmount: number; feeAmountUnits: number } {
  const feeAmountUnits = Math.max(0, Math.round(baseAmount * FEE_PERCENTAGE * 10 ** COLLATERAL_TOKEN_DECIMALS));
  return {
    feeAmount: feeAmountUnits / 10 ** COLLATERAL_TOKEN_DECIMALS,
    feeAmountUnits,
  };
}

async function insertFeeRecord(
  supabase: any,
  userId: string,
  feeType: FeeType,
  baseAmount: number,
  feeAmount: number,
  isDryRun: boolean,
  runtimeMode: RuntimeMode,
  tradeId?: string,
  positionId?: string
) {
  const feeWallet = getFeeWallet();
  return await supabase
    .from('trading_fees')
    .insert({
      user_id: userId,
      trade_id: tradeId || null,
      position_id: positionId || null,
      fee_type: feeType,
      fee_amount: feeAmount,
      fee_percentage: FEE_PERCENTAGE,
      base_amount: baseAmount,
      fee_wallet: feeWallet,
      is_dry_run: isDryRun,
      runtime_mode: runtimeMode,
      status: 'pending',
    })
    .select()
    .single();
}

async function chargeFee(
  supabase: any,
  userId: string,
  feeType: FeeType,
  baseAmount: number,
  isDryRun: boolean,
  runtimeMode: RuntimeMode = isDryRun ? 'dry_run' : 'live',
  tradeId?: string,
  positionId?: string
): Promise<FeeChargeResult> {
  const { feeAmount, feeAmountUnits } = calculateFeeAmount(baseAmount);

  if (feeAmountUnits <= 0) {
    return { feeAmount: 0, status: 'skipped' };
  }

  const { data: fee, error } = await insertFeeRecord(
    supabase,
    userId,
    feeType,
    baseAmount,
    feeAmount,
    isDryRun,
    runtimeMode,
    tradeId,
    positionId
  );

  if (error || !fee) {
    console.error('Failed to record fee:', error);
    return { feeAmount, status: 'failed', error: error?.message || 'Failed to record fee row' };
  }

  if (isDryRun) {
    const { error: updateError } = await supabase
      .from('trading_fees')
      .update({
        status: 'simulated',
        transferred_at: null,
        tx_hash: null,
      })
      .eq('id', fee.id);

    if (updateError) {
      console.error('Failed to update simulated fee row:', updateError);
      return { feeAmount, feeId: fee.id, status: 'failed', error: updateError.message };
    }

    return {
      feeAmount,
      feeId: fee.id,
      status: 'simulated',
    };
  }

  let transferResult: { success: boolean; txHash?: string; error?: string } = {
    success: false,
    error: 'Fee transfer was not attempted.',
  };

  const maxAttempts = runtimeMode === 'live' || runtimeMode === 'canary'
    ? FEE_TRANSFER_MAX_ATTEMPTS
    : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const liveContext = await loadLiveExecutionContext(supabase, userId, false);
      transferResult = liveContext.usesProxyWallet
        ? await transferFeeViaRelayer(
            liveContext.wallet,
            feeAmountUnits,
            feeType,
            userId,
            liveContext.signatureType,
            tradeId,
            positionId,
          )
        : await transferFeeDirect(liveContext.wallet, feeAmountUnits);
    } catch (transferError: any) {
      transferResult = { success: false, error: transferError.message };
    }

    if (transferResult.success) {
      break;
    }

    if (attempt < maxAttempts) {
      console.warn(`[chargeFee] Fee transfer attempt ${attempt} failed for user ${userId}; retrying...`, {
        feeType,
        runtimeMode,
        error: transferResult.error,
      });
      await sleep(FEE_TRANSFER_RETRY_DELAY_MS * attempt);
    }
  }

  const nextStatus = transferResult.success ? 'transferred' : 'failed';

  const { error: updateError } = await supabase
    .from('trading_fees')
    .update({
      status: nextStatus,
      transferred_at: transferResult.success ? new Date().toISOString() : null,
      tx_hash: transferResult.txHash || null,
    })
    .eq('id', fee.id);

  if (updateError) {
    console.error('Failed to update fee row:', updateError);
  }

  return {
    feeAmount,
    feeId: fee.id,
    status: nextStatus,
    txHash: transferResult.txHash,
    error: transferResult.error,
  };
}

async function getAppliedPositionFeeTotal(
  supabase: any,
  userId: string,
  positionId: string,
): Promise<number> {
  const { data: fees } = await supabase
    .from('trading_fees')
    .select('fee_amount, fee_type, status')
    .eq('user_id', userId)
    .eq('position_id', positionId)
    .in('status', ['transferred', 'simulated'])
    .in('fee_type', ['buy', 'sell']);

  return (fees || []).reduce((sum: number, fee: any) => sum + Number(fee.fee_amount || 0), 0);
}

async function syncClosedPositionProfitLoss(
  supabase: any,
  userId: string,
  positionId: string,
  tradeId: string | null,
  grossProfitLoss: number,
): Promise<{ netProfitLoss: number; totalFees: number }> {
  const totalFees = await getAppliedPositionFeeTotal(supabase, userId, positionId);
  const netProfitLoss = grossProfitLoss - totalFees;

  await supabase
    .from('positions')
    .update({ profit_loss: netProfitLoss })
    .eq('id', positionId);

  if (tradeId) {
    await supabase
      .from('trades')
      .update({
        profit_loss: netProfitLoss,
        fee_paid: totalFees,
      })
      .eq('id', tradeId);
  }

  return { netProfitLoss, totalFees };
}

async function updateTradeFeePaid(
  supabase: any,
  tradeId: string | undefined,
  feeAmount: number,
): Promise<void> {
  if (!tradeId) return;

  try {
    await supabase
      .from('trades')
      .update({ fee_paid: feeAmount })
      .eq('id', tradeId);
  } catch (error) {
    console.warn('[trading-worker] Failed to update trade fee_paid', {
      tradeId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function haltSessionForSafety(
  supabase: any,
  botSessionId: string,
  userId: string,
  runtimeMode: RuntimeMode,
  reason: string,
): Promise<void> {
  const stoppedAt = new Date().toISOString();

  await supabase
    .from('bot_sessions')
    .update({
      is_active: false,
      stopped_at: stoppedAt,
    })
    .eq('id', botSessionId)
    .eq('is_active', true);

  const { data: remainingSessions } = await supabase
    .from('bot_sessions')
    .select('id, runtime_mode, config_snapshot')
    .eq('user_id', userId)
    .eq('is_active', true)
    .order('started_at', { ascending: false });

  const nextMode = remainingSessions?.[0]?.runtime_mode
    || remainingSessions?.[0]?.config_snapshot?.runtime_meta?.runtime_mode
    || runtimeMode;

  await supabase
    .from('trading_configs')
    .update({
      is_active: (remainingSessions?.length || 0) > 0,
      runtime_mode: nextMode,
    })
    .eq('user_id', userId);

  await supabase.from('bot_logs').insert({
    user_id: userId,
    runtime_mode: runtimeMode,
    log_type: 'error',
    message: buildRuntimeTaggedMessage(runtimeMode, `Runtime halted for safety: ${reason}`),
  });
}

async function enforceLiveFeeSuccess(
  supabase: any,
  botSessionId: string,
  userId: string,
  runtimeMode: RuntimeMode,
  feeContext: string,
  feeResult: FeeChargeResult,
): Promise<boolean> {
  if ((runtimeMode === 'live' || runtimeMode === 'canary') && feeResult.feeAmount > 0 && feeResult.status === 'failed') {
    await haltSessionForSafety(
      supabase,
      botSessionId,
      userId,
      runtimeMode,
      `${feeContext} fee collection failed after retries. ${feeResult.error || 'Unknown fee transfer error'}`,
    );
    return false;
  }

  return true;
}

async function loadConfigForActiveSession(
  supabase: any,
  session: { id: string; user_id: string; config_snapshot?: any },
): Promise<any> {
  const { data: configRow } = await supabase
    .from('trading_configs')
    .select('config_data, is_active')
    .eq('user_id', session.user_id)
    .maybeSingle();

  if (configRow && configRow.is_active !== true) {
    await supabase
      .from('trading_configs')
      .update({ is_active: true })
      .eq('user_id', session.user_id);
  }

  return configRow?.config_data || session.config_snapshot || {};
}

interface ClaimablePosition {
  conditionId: string;
  marketId: string;
  title: string;
  outcomeIndex: number | null;
  outcomeLabel: string;
  claimableAmount: number;
}

interface ClaimGroup {
  conditionId: string;
  marketId: string;
  title: string;
  claimableAmount: number;
  indexSets: number[];
  positions: ClaimablePosition[];
}

interface ClaimExecutionResult {
  success: boolean;
  skipped?: boolean;
  conditionId: string;
  marketId: string;
  title: string;
  claimedAmount: number;
  feeAmount: number;
  feeStatus?: FeeChargeResult["status"];
  txHash?: string;
  error?: string;
}

function normalizeConditionId(rawValue: unknown): string {
  const value = String(rawValue || "").trim();
  if (!value) return "";
  return value.startsWith("0x") ? value : `0x${value}`;
}

function parseOutcomeIndex(rawValue: unknown): number | null {
  if (rawValue === undefined || rawValue === null || rawValue === "") {
    return null;
  }

  const parsed = Number(rawValue);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return parsed;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === "yes" || normalized === "up") return 0;
  if (normalized === "no" || normalized === "down") return 1;
  return null;
}

function isClaimablePosition(position: any): boolean {
  const outcome = String(position?.outcome || position?.status || "").trim().toLowerCase();
  return Boolean(
    position?.claimable ||
    position?.redeemable ||
    position?.winning === true ||
    position?.winner === true ||
    outcome === "won" ||
    outcome === "winner" ||
    outcome === "claimable" ||
    outcome === "redeemable"
  );
}

function getClaimableAmount(position: any): number {
  return Math.max(
    0,
    parseNumber(
      position?.claimableAmount ??
      position?.claimable_amount ??
      position?.redeemableAmount ??
      position?.redeemable_amount ??
      position?.currentValue ??
      position?.current_value ??
      position?.value ??
      position?.amount ??
      position?.size
    )
  );
}

function extractClaimablePositions(rawPositions: any[]): ClaimablePosition[] {
  const positions: ClaimablePosition[] = [];

  for (const position of rawPositions || []) {
    if (!isClaimablePosition(position)) continue;

    const conditionId = normalizeConditionId(
      position?.conditionId ?? position?.condition_id ?? position?.condition
    );
    if (!conditionId) continue;

    const claimableAmount = getClaimableAmount(position);
    if (claimableAmount <= 0) continue;

    positions.push({
      conditionId,
      marketId: String(
        position?.marketId ??
        position?.market_id ??
        position?.negRiskMarketId ??
        position?.neg_risk_market_id ??
        conditionId
      ),
      title: String(
        position?.title ??
        position?.question ??
        position?.marketTitle ??
        position?.market_title ??
        conditionId
      ),
      outcomeIndex: parseOutcomeIndex(position?.outcomeIndex ?? position?.outcome_index ?? position?.outcome),
      outcomeLabel: String(position?.outcome || position?.label || position?.name || "Unknown"),
      claimableAmount,
    });
  }

  return positions;
}

function buildClaimGroups(rawPositions: any[]): ClaimGroup[] {
  const grouped = new Map<string, ClaimablePosition[]>();

  for (const position of extractClaimablePositions(rawPositions)) {
    if (!grouped.has(position.conditionId)) {
      grouped.set(position.conditionId, []);
    }
    grouped.get(position.conditionId)!.push(position);
  }

  return Array.from(grouped.entries()).map(([conditionId, positions]) => {
    const indexSets = [...new Set(
      positions
        .map((position) => position.outcomeIndex)
        .filter((outcomeIndex): outcomeIndex is number => outcomeIndex !== null && outcomeIndex >= 0)
        .map((outcomeIndex) => 1 << outcomeIndex)
    )].sort((a, b) => a - b);

    return {
      conditionId,
      marketId: positions[0]?.marketId || conditionId,
      title: positions[0]?.title || conditionId,
      claimableAmount: positions.reduce((sum, position) => sum + position.claimableAmount, 0),
      indexSets,
      positions,
    };
  });
}

async function executeClaimDirect(
  wallet: any,
  conditionId: string,
  indexSets: number[],
): Promise<{ success: boolean; txHash?: string; error?: string }> {
  try {
    const ethers = await getEthers();
    const provider = new ethers.providers.JsonRpcProvider(POLYGON_RPC);
    const signer = wallet.connect(provider);
    const contract = new ethers.Contract(
      CTF_ADDRESS,
      [
        "function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets) external",
      ],
      signer,
    );

    const tx = await contract.redeemPositions(
      USDC_ADDRESS,
      ethers.constants.HashZero,
      ethers.utils.hexZeroPad(conditionId, 32),
      indexSets,
    );
    const receipt = await tx.wait();
    return {
      success: true,
      txHash: receipt?.transactionHash || tx.hash,
    };
  } catch (error: any) {
    console.error("[claim] Direct claim failed:", error);
    return { success: false, error: error?.message || "Direct claim transaction failed" };
  }
}

async function executeClaimViaRelayer(
  wallet: any,
  signatureType: number,
  userId: string,
  conditionId: string,
  indexSets: number[],
): Promise<{ success: boolean; txHash?: string; error?: string }> {
  const builderCreds = getBuilderLocalCreds();
  if (!builderCreds) {
    return {
      success: false,
      error: "Missing Polymarket builder credentials. Proxy-wallet claims require POLYMARKET_BUILDER_API_KEY, POLYMARKET_BUILDER_SECRET, and POLYMARKET_BUILDER_PASSPHRASE.",
    };
  }

  try {
    const { RelayClient, RelayerTxType, BuilderConfig } = await getPolymarketRelayerSdk();
    const ethers = await getEthers();
    const ctfInterface = new ethers.utils.Interface([
      "function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets) external",
    ]);
    const calldata = ctfInterface.encodeFunctionData("redeemPositions", [
      USDC_ADDRESS,
      ethers.constants.HashZero,
      ethers.utils.hexZeroPad(conditionId, 32),
      indexSets,
    ]);

    const relayerTxType = signatureType === 2
      ? RelayerTxType.SAFE
      : RelayerTxType.PROXY;

    const client = new RelayClient(
      POLYMARKET_RELAYER_URL,
      CHAIN_ID,
      wallet,
      new BuilderConfig({ localBuilderCreds: builderCreds }),
      relayerTxType,
    );

    const metadata = [
      "degenscalper-claim",
      userId,
      conditionId,
      Date.now().toString(),
    ].join(":");

    const response = await client.execute(
      [{ to: CTF_ADDRESS, data: calldata, value: "0" }],
      metadata,
    );

    const result = await response.wait();
    if (!result) {
      return {
        success: false,
        error: `Relayer claim transaction ${response.transactionID} failed or timed out.`,
      };
    }

    return {
      success: true,
      txHash: result.transactionHash || response.transactionHash,
    };
  } catch (error: any) {
    console.error("[claim] Relayer claim failed:", error);
    return { success: false, error: error?.message || "Relayer claim transaction failed" };
  }
}

async function claimConditionWinnings(
  supabase: any,
  userId: string,
  claimGroup: ClaimGroup,
  claimType: "AUTO" | "MANUAL",
): Promise<ClaimExecutionResult> {
  if (claimGroup.indexSets.length === 0) {
    return {
      success: false,
      skipped: true,
      conditionId: claimGroup.conditionId,
      marketId: claimGroup.marketId,
      title: claimGroup.title,
      claimedAmount: 0,
      feeAmount: 0,
      error: "No redeemable outcome indexes found for this condition.",
    };
  }

  const { data: inFlightClaim } = await supabase
    .from("winnings_claims")
    .select("id, status")
    .eq("user_id", userId)
    .eq("condition_id", claimGroup.conditionId)
    .in("status", ["pending", "claimed"])
    .maybeSingle();

  if (inFlightClaim?.id) {
    return {
      success: inFlightClaim.status === "claimed",
      skipped: true,
      conditionId: claimGroup.conditionId,
      marketId: claimGroup.marketId,
      title: claimGroup.title,
      claimedAmount: 0,
      feeAmount: 0,
      error: inFlightClaim.status === "claimed"
        ? undefined
        : "A claim for this market is already being processed.",
    };
  }

  const { data: claimRecord, error: claimInsertError } = await supabase
    .from("winnings_claims")
    .insert({
      user_id: userId,
      market_id: claimGroup.marketId,
      condition_id: claimGroup.conditionId,
      amount_claimed: claimGroup.claimableAmount,
      claim_type: claimType,
      status: "pending",
    })
    .select("id")
    .single();

  if (claimInsertError || !claimRecord?.id) {
    if (claimInsertError?.code === "23505") {
      return {
        success: true,
        skipped: true,
        conditionId: claimGroup.conditionId,
        marketId: claimGroup.marketId,
        title: claimGroup.title,
        claimedAmount: 0,
        feeAmount: 0,
      };
    }

    return {
      success: false,
      conditionId: claimGroup.conditionId,
      marketId: claimGroup.marketId,
      title: claimGroup.title,
      claimedAmount: 0,
      feeAmount: 0,
      error: claimInsertError?.message || "Failed to record pending claim.",
    };
  }

  let claimTxResult: { success: boolean; txHash?: string; error?: string };
  try {
    const liveContext = await loadLiveExecutionContext(supabase, userId, true);
    claimTxResult = liveContext.usesProxyWallet
      ? await executeClaimViaRelayer(
          liveContext.wallet,
          liveContext.signatureType,
          userId,
          claimGroup.conditionId,
          claimGroup.indexSets,
        )
      : await executeClaimDirect(
          liveContext.wallet,
          claimGroup.conditionId,
          claimGroup.indexSets,
        );
  } catch (claimError: any) {
    claimTxResult = { success: false, error: claimError?.message || "Claim execution failed" };
  }

  if (!claimTxResult.success) {
    await supabase
      .from("winnings_claims")
      .update({
        status: "failed",
        error_message: claimTxResult.error || "Claim transaction failed",
      })
      .eq("id", claimRecord.id);

    return {
      success: false,
      conditionId: claimGroup.conditionId,
      marketId: claimGroup.marketId,
      title: claimGroup.title,
      claimedAmount: 0,
      feeAmount: 0,
      error: claimTxResult.error || "Claim transaction failed",
    };
  }

  const feeResult = await chargeFee(
    supabase,
    userId,
    "claim",
    claimGroup.claimableAmount,
    false,
  );

  const nextErrorMessage = feeResult.status === "failed"
    ? feeResult.error || "Claim fee transfer failed"
    : null;

  await supabase
    .from("winnings_claims")
    .update({
      status: "claimed",
      amount_claimed: claimGroup.claimableAmount,
      fee_amount: feeResult.feeAmount,
      transaction_hash: claimTxResult.txHash || null,
      claimed_at: new Date().toISOString(),
      error_message: nextErrorMessage,
    })
    .eq("id", claimRecord.id);

  const feeLogType = feeResult.status === "failed" ? "warning" : "info";
  await supabase.from("bot_logs").insert([
    {
      user_id: userId,
      log_type: "success",
      message: `CLAIMED ${claimGroup.title} | Gross: $${claimGroup.claimableAmount.toFixed(2)} | TX: ${claimTxResult.txHash || "pending"}`,
    },
    {
      user_id: userId,
      log_type: feeLogType,
      message: feeResult.feeAmount > 0
        ? feeResult.status === "failed"
          ? `CLAIM FEE TRANSFER FAILED: $${feeResult.feeAmount.toFixed(4)} | ${feeResult.error || "Unknown fee transfer error"}`
          : `FEE COLLECTED: $${feeResult.feeAmount.toFixed(4)} (0.1%) on CLAIM${feeResult.txHash ? ` | TX: ${feeResult.txHash}` : ""}`
        : "Claim completed with no additional fee transfer required.",
    },
  ]);

  await sendDiscordWebhook(supabase, userId, {
    title: "Winnings Claimed",
    color: 0x00C853,
    fields: [
      { name: "Market", value: claimGroup.title, inline: false },
      { name: "Gross Claimed", value: `$${claimGroup.claimableAmount.toFixed(2)}`, inline: true },
      { name: "Fee", value: `$${feeResult.feeAmount.toFixed(4)}`, inline: true },
      { name: "Net", value: `$${Math.max(0, claimGroup.claimableAmount - feeResult.feeAmount).toFixed(2)}`, inline: true },
      { name: "Mode", value: claimType === "AUTO" ? "Auto Claim" : "Manual Claim", inline: true },
      { name: "Transaction", value: claimTxResult.txHash || "Pending", inline: false },
    ],
    footer: { text: WEBHOOK_FOOTER },
    timestamp: new Date().toISOString(),
  });

  return {
    success: true,
    conditionId: claimGroup.conditionId,
    marketId: claimGroup.marketId,
    title: claimGroup.title,
    claimedAmount: claimGroup.claimableAmount,
    feeAmount: feeResult.feeAmount,
    feeStatus: feeResult.status,
    txHash: claimTxResult.txHash,
    error: nextErrorMessage || undefined,
  };
}

async function claimEligibleWinnings(
  supabase: any,
  userId: string,
  options: {
    claimType: "AUTO" | "MANUAL";
    minAmount?: number;
    conditionId?: string | null;
  },
): Promise<{
  success: boolean;
  claimedAmount: number;
  feeAmount: number;
  processed: number;
  results: ClaimExecutionResult[];
}> {
  const liveContext = await loadPolymarketAccountContext(supabase, userId, {
    persistResolvedFunder: true,
  });
  const balanceSnapshot = await fetchAuthenticatedBalanceSnapshot(supabase, userId, liveContext);
  let claimGroups = buildClaimGroups(balanceSnapshot.rawPositions || []);

  if (options.conditionId) {
    const normalizedConditionId = normalizeConditionId(options.conditionId);
    claimGroups = claimGroups.filter((group) => group.conditionId.toLowerCase() === normalizedConditionId.toLowerCase());
  }

  const minAmount = Math.max(0, Number(options.minAmount ?? 0));
  claimGroups = claimGroups.filter((group) => group.claimableAmount >= minAmount);

  const results: ClaimExecutionResult[] = [];
  for (const claimGroup of claimGroups) {
    results.push(await claimConditionWinnings(supabase, userId, claimGroup, options.claimType));
  }

  return {
    success: results.every((result) => (result.success || result.skipped) && !result.error),
    claimedAmount: results.reduce((sum, result) => sum + (result.success ? result.claimedAmount : 0), 0),
    feeAmount: results.reduce((sum, result) => sum + (result.success ? result.feeAmount : 0), 0),
    processed: results.filter((result) => result.success).length,
    results,
  };
}

async function checkAndProcessAutoClaims(supabase: any): Promise<number> {
  const { data: autoClaimUsers } = await supabase
    .from("auto_claim_settings")
    .select("user_id, enabled, min_amount, check_interval_minutes, last_checked_at, last_claimed_at")
    .eq("enabled", true);

  if (!autoClaimUsers?.length) {
    return 0;
  }

  let processed = 0;
  for (const settings of autoClaimUsers) {
    const checkIntervalMinutes = Math.max(1, Number(settings.check_interval_minutes || 60));
    const lastCheckedAt = settings.last_checked_at ? new Date(settings.last_checked_at).getTime() : 0;
    const dueAt = lastCheckedAt + checkIntervalMinutes * 60 * 1000;

    if (lastCheckedAt && dueAt > Date.now()) {
      continue;
    }

    try {
      const result = await claimEligibleWinnings(supabase, settings.user_id, {
        claimType: "AUTO",
        minAmount: Number(settings.min_amount || 0),
      });

      await supabase
        .from("auto_claim_settings")
        .update({
          last_checked_at: new Date().toISOString(),
          last_claimed_at: result.processed > 0 ? new Date().toISOString() : settings.last_claimed_at || null,
          last_error: result.success ? null : result.results.find((entry) => entry.error)?.error || null,
        })
        .eq("user_id", settings.user_id);

      processed += result.processed;
    } catch (error: any) {
      await supabase
        .from("auto_claim_settings")
        .update({
          last_checked_at: new Date().toISOString(),
          last_error: error?.message || "Auto-claim failed",
        })
        .eq("user_id", settings.user_id);
    }
  }

  return processed;
}

interface LiveMarket {
  market_id: string;
  asset: string;
  market_type: string;
  direction: string;
  up_price: number;
  down_price: number;
  crypto_price: number;
  opening_price: number;
  target_price: number;
  percent_diff: number;
  time_left: number;
  reversal_prob: number;
  quartile: number;
  is_active: boolean;
  raw_data?: any;
}

function parseTimestampMs(value: unknown): number | null {
  if (!value) return null;
  const ms = new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function calculateMarketEndTime(marketType: string, referenceTimestampMs: number = Date.now()): Date {
  const nowMs = referenceTimestampMs;

  const durations: Record<string, number> = {
    '5M': 5 * 60 * 1000, '5m': 5 * 60 * 1000,
    '15M': 15 * 60 * 1000, '15m': 15 * 60 * 1000,
    '1H': 60 * 60 * 1000, '1h': 60 * 60 * 1000,
    '4H': 4 * 60 * 60 * 1000, '4h': 4 * 60 * 60 * 1000,
  };

  const duration = durations[marketType] || 15 * 60 * 1000;
  const currentPeriodStart = Math.floor(nowMs / duration) * duration;
  const periodEnd = currentPeriodStart + duration;

  return new Date(periodEnd);
}

function resolveLiveMarketEndTime(market?: Partial<LiveMarket> | null, fallbackTimestampMs: number = Date.now()): Date {
  const explicitEndTimeMs = parseTimestampMs(
    market?.raw_data?.endDate || (market as any)?.endDate || (market as any)?.end_date_iso,
  );

  if (explicitEndTimeMs !== null) {
    return new Date(explicitEndTimeMs);
  }

  return calculateMarketEndTime(String(market?.market_type || ''), fallbackTimestampMs);
}

function getPositionMarketExpiryMs(position: any, market?: Partial<LiveMarket> | null): number | null {
  const positionEndTimeMs = parseTimestampMs(position?.market_end_time);
  if (positionEndTimeMs !== null) {
    return positionEndTimeMs;
  }

  const marketEndTimeMs = parseTimestampMs(
    market?.raw_data?.endDate || (market as any)?.endDate || (market as any)?.end_date_iso,
  );
  if (marketEndTimeMs !== null) {
    return marketEndTimeMs;
  }

  const createdAtMs = parseTimestampMs(position?.created_at);
  if (createdAtMs !== null) {
    return calculateMarketEndTime(String(position?.market_type || market?.market_type || ''), createdAtMs).getTime();
  }

  return null;
}

function isMarketRecordExpired(market?: Partial<LiveMarket> | null): boolean {
  if (!market) return false;

  const explicitEndTimeMs = parseTimestampMs(
    market.raw_data?.endDate || (market as any)?.endDate || (market as any)?.end_date_iso,
  );
  if (explicitEndTimeMs !== null) {
    return Date.now() >= explicitEndTimeMs;
  }

  const timeLeft = Number((market as any).time_left);
  return Number.isFinite(timeLeft) ? timeLeft <= 0 : false;
}

function isPositionMarketExpired(position: any, market?: Partial<LiveMarket> | null): boolean {
  const endTimeMs = getPositionMarketExpiryMs(position, market);
  if (endTimeMs !== null) {
    return Date.now() >= endTimeMs;
  }

  return isMarketRecordExpired(market);
}

interface BuyTrigger {
  market_types?: string[];
  assets?: string[];
  time_left_min?: number;
  time_left_max?: number;
  rev_prob_max?: number;
  rev_prob_min?: number;
  price_max?: number;
  price_min?: number;
  pct_change_min?: number;
  pct_change_max?: number;
  require_price_above_target?: boolean;
  require_price_vs_prob_margin?: boolean;
  quartiles?: number[];
}

interface SellTrigger extends BuyTrigger {
  require_price_below_target?: boolean;
  stop_loss_pct?: number;
  stop_loss_cents?: number;
  take_profit_pct?: number;
  take_profit_cents?: number;
}

async function sendDiscordWebhook(supabase: any, userId: string, embed: any, runtimeMode: RuntimeMode = 'live') {
  if (runtimeMode === 'shadow') {
    return;
  }

  try {
    const webhook = await loadDiscordWebhookConfig(supabase, userId);
    if (!webhook.hasWebhook || !webhook.isEnabled || !webhook.webhookUrl) return;

    const result = await sendDiscordWebhookMessage(webhook.webhookUrl, {
      embeds: [embed],
      username: WEBHOOK_USERNAME,
      avatar_url: WEBHOOK_AVATAR,
    });

    if (!result.ok) {
      console.warn('[trading-worker] Discord webhook delivery failed', {
        userId,
        runtimeMode,
        status: result.status,
        body: result.body,
      });
    }
  } catch (error) {
    console.error('Discord webhook error:', error);
  }
}

async function checkAndSendHourlyReport(supabase: any, userId: string, config: any, botSessionId: string) {
  try {
    const webhook = await loadDiscordWebhookConfig(supabase, userId);
    if (!webhook.hasWebhook || !webhook.isEnabled || !webhook.hourlyReportEnabled || !webhook.webhookUrl) return;

    const now = new Date();
    const lastReport = webhook.lastHourlyReportAt ? new Date(webhook.lastHourlyReportAt) : null;
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);

    if (lastReport && lastReport > oneHourAgo) return;

    const { data: sessionRecord } = await supabase
      .from('bot_sessions')
      .select('runtime_mode')
      .eq('id', botSessionId)
      .maybeSingle();

    const resolvedMode = await getResolvedRuntimeModeForUser(
      supabase,
      userId,
      config,
      sessionRecord?.runtime_mode || null,
    );
    const runtimeMode = resolvedMode.kind;
    const isDryRun = resolvedMode.isSimulation;
    const tradingMode = resolvedMode.label;

    if (runtimeMode === 'shadow') {
      return;
    }

    const hourStart = lastReport || new Date(now.getTime() - 60 * 60 * 1000);
    const previousData = webhook.hourlyReportData || {};

    const { data: hourTrades } = await supabase
      .from('trades')
      .select('side, profit_loss, is_dry_run')
      .eq('user_id', userId)
      .eq('runtime_mode', runtimeMode)
      .gte('created_at', hourStart.toISOString());

    const { data: claimFees } = await supabase
      .from('trading_fees')
      .select('fee_amount')
      .eq('user_id', userId)
      .eq('runtime_mode', runtimeMode)
      .eq('status', 'transferred')
      .eq('fee_type', 'claim')
      .gte('created_at', hourStart.toISOString());

    const { data: activePositions } = await supabase
      .from('positions')
      .select('id, entry_price, current_price, quantity, direction')
      .eq('user_id', userId)
      .eq('runtime_mode', runtimeMode)
      .eq('is_active', true);

    const activePositionIds = (activePositions || [])
      .map((position: any) => position?.id)
      .filter((positionId: string | null | undefined) => typeof positionId === 'string' && positionId.length > 0);

    const { data: activeBuyFees } = activePositionIds.length > 0
      ? await supabase
          .from('trading_fees')
          .select('position_id, fee_amount')
          .eq('user_id', userId)
          .eq('fee_type', 'buy')
          .in('status', ['transferred', 'simulated'])
          .in('position_id', activePositionIds)
      : { data: [] };

    const activeBuyFeeByPosition = new Map<string, number>();
    for (const fee of activeBuyFees || []) {
      const positionId = String(fee.position_id || '');
      if (!positionId) continue;
      activeBuyFeeByPosition.set(
        positionId,
        (activeBuyFeeByPosition.get(positionId) || 0) + Number(fee.fee_amount || 0),
      );
    }

    const trades = hourTrades || [];
    const buyTrades = trades.filter((t: any) => t.side === 'BUY').length;
    const sellTrades = trades.filter((t: any) => t.side === 'SELL' || t.side === 'SETTLE');
    const wins = sellTrades.filter((t: any) => (t.profit_loss || 0) > 0).length;
    const totalClosedTrades = sellTrades.length;
    const winRate = totalClosedTrades > 0 ? (wins / totalClosedTrades * 100).toFixed(1) : '0.0';

    const realizedPnL = sellTrades.reduce((sum: number, t: any) => sum + Number(t.profit_loss || 0), 0);
    const claimFeeTotal = (claimFees || []).reduce((sum: number, fee: any) => sum + Number(fee.fee_amount || 0), 0);

    let unrealizedPnL = 0;
    let activePositionValue = 0;
    if (activePositions) {
      for (const pos of activePositions) {
        const entryValue = (pos.entry_price / 100) * pos.quantity;
        const effectiveCurrentPrice = Number.isFinite(Number(pos.current_price))
          ? Number(pos.current_price)
          : Number(pos.entry_price);
        const currentValue = (effectiveCurrentPrice / 100) * pos.quantity;
        const appliedBuyFee = activeBuyFeeByPosition.get(String(pos.id || '')) || 0;
        unrealizedPnL += currentValue - entryValue - appliedBuyFee;
        activePositionValue += currentValue;
      }
    }

    const totalPnL = realizedPnL + unrealizedPnL - claimFeeTotal;
    let currentBalance = isDryRun
      ? getCurrentSimulationAvailableBalance(config, runtimeMode) + activePositionValue
      : 0;

    if (!isDryRun) {
      try {
        const liveContext = await loadPolymarketAccountContext(supabase, userId);
        const liveBalance = await fetchAuthenticatedBalanceSnapshot(supabase, userId, liveContext);
        currentBalance = liveBalance.totalBalance;
      } catch (balanceError: any) {
        console.warn('[trading-worker] Failed to fetch live balance for hourly report:', balanceError?.message || balanceError);
      }
    }

    if (!isDryRun && currentBalance <= 0 && typeof previousData.end_balance === 'number') {
      currentBalance = previousData.end_balance + totalPnL;
    }

    const derivedStartBalance = Math.max(0, currentBalance - totalPnL);
    const previousBalanceMode = String(previousData.balance_mode || '').trim().toLowerCase();
    const canReusePreviousEndBalance = typeof previousData.end_balance === 'number'
      && (!isDryRun || previousBalanceMode === 'live_total' || previousBalanceMode === 'equity' || previousBalanceMode.endsWith('_equity'));
    const startBalance = canReusePreviousEndBalance
      ? previousData.end_balance
      : derivedStartBalance;

    const formatPnL = (val: number) => {
      const prefix = val >= 0 ? '+' : '';
      return `${prefix}$${val.toFixed(2)}`;
    };

    const embed = {
      title: 'Hourly Trading Report',
      color: totalPnL >= 0 ? 0x00ff00 : 0xff4444,
      fields: [
        { name: 'Mode', value: tradingMode, inline: true },
        { name: 'Start Balance', value: `$${startBalance.toFixed(2)}`, inline: true },
        { name: 'Current Balance', value: `$${currentBalance.toFixed(2)}`, inline: true },
        { name: 'Trades This Hour', value: `${buyTrades} buys, ${totalClosedTrades} closes`, inline: true },
        { name: 'Win Rate', value: `${winRate}%`, inline: true },
        { name: 'Active Positions', value: `${(activePositions || []).length}`, inline: true },
        { name: 'Realized P/L', value: formatPnL(realizedPnL), inline: true },
        { name: 'Unrealized P/L', value: formatPnL(unrealizedPnL), inline: true },
        { name: 'Claim Fees', value: formatPnL(-claimFeeTotal), inline: true },
        { name: 'Total P/L', value: formatPnL(totalPnL), inline: true },
      ],
      footer: { text: WEBHOOK_FOOTER },
      timestamp: now.toISOString(),
    };

    const delivery = await sendDiscordWebhookMessage(webhook.webhookUrl, {
      embeds: [embed],
      username: WEBHOOK_USERNAME,
      avatar_url: WEBHOOK_AVATAR,
    });

    if (!delivery.ok) {
      await supabase.from('bot_logs').insert({
        user_id: userId,
        runtime_mode: runtimeMode,
        log_type: 'warning',
        message: buildRuntimeTaggedMessage(runtimeMode, `Hourly report delivery failed (${delivery.status}): ${delivery.body || 'No response body'}`),
      });
      return;
    }

    await supabase
      .from('discord_webhooks')
      .update({
        last_hourly_report_at: now.toISOString(),
        hourly_report_data: {
          end_balance: currentBalance,
          last_realized_pnl: realizedPnL,
          balance_mode: isDryRun ? `${runtimeMode}_equity` : 'live_total',
        }
      })
      .eq('user_id', userId);

    await supabase.from('bot_logs').insert({
      user_id: userId,
      runtime_mode: runtimeMode,
      log_type: 'info',
      message: buildRuntimeTaggedMessage(runtimeMode, `Hourly report sent: ${totalClosedTrades} trades, ${winRate}% win rate, P/L: ${formatPnL(totalPnL)}`)
    });

  } catch (error) {
    console.error('Hourly report error:', error);
  }
}

async function rawHttpRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = parsed.port ? parseInt(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  const path = parsed.pathname + parsed.search;
  const isHttps = parsed.protocol === 'https:';

  const headerLines: string[] = [];
  for (const [k, v] of Object.entries(headers)) {
    headerLines.push(`${k}: ${v}`);
  }
  if (body) {
    const bodyBytes = new TextEncoder().encode(body);
    headerLines.push(`Content-Length: ${bodyBytes.length}`);
    if (!headers['Content-Type']) headerLines.push('Content-Type: application/json');
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    headerLines.push('Content-Length: 0');
  }
  headerLines.push('Connection: close');

  const reqStr = [
    `${method} ${path} HTTP/1.1`,
    `Host: ${host}`,
    ...headerLines,
    '',
    body || '',
  ].join('\r\n');

  const reqBytes = new TextEncoder().encode(reqStr);

  console.log(`[rawHttp] ${method} ${url} via raw ${isHttps ? 'TLS' : 'TCP'} (${Object.keys(headers).join(', ')})`);

  let conn: Deno.TlsConn | Deno.TcpConn;
  try {
    if (isHttps) {
      conn = await Deno.connectTls({ hostname: host, port });
    } else {
      conn = await Deno.connect({ hostname: host, port });
    }
  } catch (connErr) {
    console.error(`[rawHttp] Connection failed: ${(connErr as Error).message}`);
    throw connErr;
  }

  try {
    let written = 0;
    while (written < reqBytes.length) {
      written += await conn.write(reqBytes.subarray(written));
    }

    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    const buf = new Uint8Array(8192);
    while (true) {
      let n: number | null;
      try {
        n = await conn.read(buf);
      } catch {
        break;
      }
      if (n === null || n === 0) break;
      const chunk = new Uint8Array(n);
      chunk.set(buf.subarray(0, n));
      chunks.push(chunk);
      totalLen += n;
    }

    const full = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      full.set(c, offset);
      offset += c.length;
    }
    const raw = new TextDecoder().decode(full);

    const headerEnd = raw.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      console.error('[rawHttp] No header/body separator found');
      return { status: 0, body: raw };
    }

    const headerSection = raw.substring(0, headerEnd);
    const statusMatch = headerSection.match(/^HTTP\/[\d.]+ (\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1]) : 0;

    let responseBody = raw.substring(headerEnd + 4);

    if (headerSection.toLowerCase().includes('transfer-encoding: chunked')) {
      let decoded = '';
      let remaining = responseBody;
      while (remaining.length > 0) {
        const lineEnd = remaining.indexOf('\r\n');
        if (lineEnd === -1) break;
        const chunkSize = parseInt(remaining.substring(0, lineEnd), 16);
        if (isNaN(chunkSize) || chunkSize === 0) break;
        decoded += remaining.substring(lineEnd + 2, lineEnd + 2 + chunkSize);
        remaining = remaining.substring(lineEnd + 2 + chunkSize + 2);
      }
      responseBody = decoded;
    }

    console.log(`[rawHttp] Response: ${status} (${responseBody.length} bytes)`);
    return { status, body: responseBody };
  } finally {
    try { conn.close(); } catch {}
  }
}

const CLOB_API_DEFAULT = 'https://clob.polymarket.com';
const CHAIN_ID = 137;

let _serverTimeOffset = 0;
async function syncServerTime(clobApi?: string): Promise<void> {
  const endpoints = [];
  if (clobApi && clobApi !== CLOB_API_DEFAULT) endpoints.push(clobApi);
  endpoints.push(CLOB_API_DEFAULT);

  for (const ep of endpoints) {
    try {
      const localBefore = Math.floor(Date.now() / 1000);
      const resp = await fetch(`${ep}/time`);
      if (resp.ok) {
        const serverTime = await resp.json();
        const localAfter = Math.floor(Date.now() / 1000);
        const localMid = Math.floor((localBefore + localAfter) / 2);
        _serverTimeOffset = serverTime - localMid;
        console.log(`[TimeSync] via ${ep} | Server: ${serverTime}, local: ${localMid}, offset: ${_serverTimeOffset}s`);
        return;
      }
    } catch (e) {
      console.log(`[TimeSync] Failed via ${ep}: ${(e as Error).message}`);
    }
  }
}

function getAdjustedTimestamp(): string {
  return (Math.floor(Date.now() / 1000) + _serverTimeOffset).toString();
}
const CTF_EXCHANGE = '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E';
const NEG_RISK_CTF_EXCHANGE = '0xC5d563A36AE78145C45a50134d48A1215220f80a';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const PROXY_FACTORY = '0xaB45c5A4B0c941a2F231C04C3f49182e1A254052';
const PROXY_INIT_CODE_HASH = '0xd21df8dc65880a8606f09fe0ce3df9b8869287ab0b058be05aa9e8af6330a00b';

function derivePolymarketProxyAddress(eoaAddress: string): string {
  const { ethers: eth } = _ethers ? { ethers: _ethers } : { ethers: null };
  if (!eth) throw new Error('ethers not loaded');
  const salt = eth.utils.keccak256(
    eth.utils.solidityPack(['address'], [eoaAddress])
  );
  return eth.utils.getCreate2Address(PROXY_FACTORY, salt, PROXY_INIT_CODE_HASH);
}
const COLLATERAL_TOKEN_DECIMALS = 6;
const USDC_ADDRESS = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const CTF_ADDRESS = '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045';
const NEG_RISK_ADAPTER = '0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296';
const POLYGON_RPC = 'https://polygon-rpc.com';
const MAX_UINT256 = '115792089237316195423570985008687907853269984665640564039457584007913129639935';

const ERC20_APPROVE_ABI = [
  'function approve(address spender, uint256 amount) external returns (bool)',
  'function allowance(address owner, address spender) external view returns (uint256)'
];
const ERC1155_APPROVAL_ABI = [
  'function setApprovalForAll(address operator, bool approved) external',
  'function isApprovedForAll(address account, address operator) external view returns (bool)'
];

async function ensureAllowances(wallet: any, supabase: any, userId: string): Promise<void> {
  const ethers = await getEthers();
  const provider = new ethers.providers.JsonRpcProvider(POLYGON_RPC);
  const signer = wallet.connect(provider);
  const eoaAddress = wallet.address;

  const usdc = new ethers.Contract(USDC_ADDRESS, ERC20_APPROVE_ABI, signer);
  const ctf = new ethers.Contract(CTF_ADDRESS, ERC1155_APPROVAL_ABI, signer);

  const targets = [CTF_EXCHANGE, NEG_RISK_CTF_EXCHANGE, NEG_RISK_ADAPTER];
  const minAllowance = ethers.BigNumber.from('1000000000');
  let txCount = 0;

  for (const target of targets) {
    try {
      const currentAllowance = await usdc.allowance(eoaAddress, target);
      if (currentAllowance.lt(minAllowance)) {
        console.log(`[Allowance] Approving USDC for ${target}...`);
        const tx = await usdc.approve(target, MAX_UINT256);
        await tx.wait();
        console.log(`[Allowance] USDC approved for ${target}: ${tx.hash}`);
        txCount++;
      }
    } catch (e: any) {
      console.warn(`[Allowance] USDC approve failed for ${target}: ${e.message}`);
    }

    try {
      const isApproved = await ctf.isApprovedForAll(eoaAddress, target);
      if (!isApproved) {
        console.log(`[Allowance] Setting CTF approval for ${target}...`);
        const tx = await ctf.setApprovalForAll(target, true);
        await tx.wait();
        console.log(`[Allowance] CTF approved for ${target}: ${tx.hash}`);
        txCount++;
      }
    } catch (e: any) {
      console.warn(`[Allowance] CTF approval failed for ${target}: ${e.message}`);
    }
  }

  if (txCount > 0) {
    console.log(`[Allowance] Set ${txCount} approvals for ${eoaAddress}`);
    await supabase.from('bot_logs').insert({
      user_id: userId,
      log_type: 'info',
      message: `Set ${txCount} exchange approval(s) for wallet ${eoaAddress.slice(0, 10)}... (one-time setup)`
    });
  }
}

interface ApiCreds {
  key: string;
  secret: string;
  passphrase: string;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const std = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
  const bin = atob(std);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function buildHmacSignature(
  secret: string,
  timestamp: string,
  method: string,
  requestPath: string,
  body?: string
): Promise<string> {
  let message = timestamp + method + requestPath;
  if (body !== undefined) message += body;

  const keyData = base64ToArrayBuffer(secret);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
  const b64 = arrayBufferToBase64(sigBuf);
  return b64.replace(/\+/g, '-').replace(/\//g, '_');
}

async function createL2Headers(
  wallet: any,
  creds: ApiCreds,
  method: string,
  requestPath: string,
  body?: string
): Promise<Record<string, string>> {
  const timestamp = getAdjustedTimestamp();
  const hmacSig = await buildHmacSignature(creds.secret, timestamp, method, requestPath, body);
  return {
    'POLY_ADDRESS': wallet.address,
    'POLY_SIGNATURE': hmacSig,
    'POLY_TIMESTAMP': timestamp,
    'POLY_API_KEY': creds.key,
    'POLY_PASSPHRASE': creds.passphrase,
    'User-Agent': '@polymarket/clob-client',
    'Accept': '*/*',
  };
}

async function fetchMarketFeeRate(tokenId: string, clobApi: string): Promise<string> {
  try {
    const resp = await fetch(`${clobApi}/fee-rate?token_id=${tokenId}`);
    if (resp.ok) {
      const data = await resp.json();
      const rate = data?.base_fee ?? data?.fee_rate_bps ?? data?.feeRateBps ?? '0';
      console.log(`[fetchMarketFeeRate] tokenId=${tokenId} feeRateBps=${rate} raw=${JSON.stringify(data)}`);
      return rate.toString();
    }
    console.warn(`[fetchMarketFeeRate] HTTP ${resp.status}, defaulting to 0`);
    return '0';
  } catch (e: any) {
    console.warn(`[fetchMarketFeeRate] Error: ${e.message}, defaulting to 0`);
    return '0';
  }
}

function buildOrderTypedData(
  salt: number,
  makerAddress: string,
  signerAddress: string,
  tokenId: string,
  makerAmount: string,
  takerAmount: string,
  sideEnum: number,
  expiration: number,
  sigType: number,
  isNegRisk: boolean,
  feeRateBps: string = '0'
) {
  const exchangeAddress = isNegRisk ? NEG_RISK_CTF_EXCHANGE : CTF_EXCHANGE;
  const domain = {
    name: 'Polymarket CTF Exchange',
    version: '1',
    chainId: CHAIN_ID,
    verifyingContract: exchangeAddress,
  };
  const types = {
    Order: [
      { name: 'salt', type: 'uint256' },
      { name: 'maker', type: 'address' },
      { name: 'signer', type: 'address' },
      { name: 'taker', type: 'address' },
      { name: 'tokenId', type: 'uint256' },
      { name: 'makerAmount', type: 'uint256' },
      { name: 'takerAmount', type: 'uint256' },
      { name: 'expiration', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'feeRateBps', type: 'uint256' },
      { name: 'side', type: 'uint8' },
      { name: 'signatureType', type: 'uint8' },
    ],
  };
  const value = {
    salt: salt.toString(),
    maker: makerAddress,
    signer: signerAddress,
    taker: ZERO_ADDRESS,
    tokenId: tokenId,
    makerAmount: makerAmount,
    takerAmount: takerAmount,
    expiration: expiration.toString(),
    nonce: '0',
    feeRateBps: feeRateBps,
    side: sideEnum,
    signatureType: sigType,
  };
  return { domain, types, value };
}

async function signAndSubmitOrder(
  wallet: any,
  creds: ApiCreds,
  tokenId: string,
  side: 'BUY' | 'SELL',
  price: number,
  size: number,
  isNegRisk: boolean,
  clobApi: string,
  funderAddress?: string
): Promise<{ success: boolean; orderId?: string; error?: string }> {
  try {
    const eoaAddress = wallet.address;
    const hasFunder = funderAddress && funderAddress.toLowerCase() !== eoaAddress.toLowerCase();
    const makerAddress = hasFunder ? funderAddress : eoaAddress;
    const sigType = hasFunder ? 1 : 0;
    const salt = Math.round(Math.random() * Date.now());
    const expiration = 0;
    const sideEnum = side === 'BUY' ? 0 : 1;

    const sizeRaw = Math.floor(size * 10 ** COLLATERAL_TOKEN_DECIMALS);
    let makerAmount: number;
    let takerAmount: number;
    if (side === 'BUY') {
      takerAmount = sizeRaw;
      makerAmount = Math.floor(sizeRaw * price);
    } else {
      makerAmount = sizeRaw;
      takerAmount = Math.floor(sizeRaw * price);
    }

    const feeRateBps = await fetchMarketFeeRate(tokenId, clobApi);
    console.log(`[Order] addresses: eoa=${eoaAddress} maker=${makerAddress} funder=${funderAddress || 'none'} sigType=${sigType} feeRateBps=${feeRateBps}`);

    const { domain, types, value } = buildOrderTypedData(
      salt, makerAddress, eoaAddress, tokenId,
      makerAmount.toString(), takerAmount.toString(),
      sideEnum, expiration, sigType, isNegRisk, feeRateBps
    );
    const signature = await wallet._signTypedData(domain, types, value);

    const orderPayload = {
      deferExec: false,
      order: {
        salt: Number(salt),
        maker: makerAddress,
        signer: eoaAddress,
        taker: ZERO_ADDRESS,
        tokenId,
        makerAmount: makerAmount.toString(),
        takerAmount: takerAmount.toString(),
        side,
        expiration: expiration.toString(),
        nonce: '0',
        feeRateBps: feeRateBps,
        signatureType: sigType,
        signature,
      },
      owner: creds.key,
      orderType: 'GTC',
    };

    const orderJson = JSON.stringify(orderPayload);
    const requestPath = '/order';
    const l2Headers = await createL2Headers(wallet, creds, 'POST', requestPath, orderJson);
    const allHeaders = { 'Content-Type': 'application/json', ...l2Headers };

    console.log(`Submitting order | side=${side} tokenId=${tokenId} price=${price} size=${size} maker=${makerAddress} signer=${eoaAddress}`);
    console.log(`[Order] owner=${creds.key} sigType=${sigType} target=${clobApi}`);

    const orderUrl = `${clobApi}${requestPath}`;
    let responseText = '';
    let responseStatus = 0;

    try {
      console.log(`[Order] rawHttp POST ${orderUrl}`);
      const rawResp = await rawHttpRequest(orderUrl, 'POST', allHeaders, orderJson);
      responseStatus = rawResp.status;
      responseText = rawResp.body;
      console.log(`[Order] response: ${responseStatus} ${responseText.substring(0, 300)}`);
    } catch (rawErr) {
      console.log(`[Order] rawHttp failed: ${(rawErr as Error).message}, trying fetch fallback...`);
      try {
        const fetchResp = await fetch(orderUrl, {
          method: 'POST',
          headers: allHeaders,
          body: orderJson,
        });
        responseStatus = fetchResp.status;
        responseText = await fetchResp.text();
        console.log(`[Order] fetch response: ${responseStatus} ${responseText.substring(0, 300)}`);
      } catch (fetchErr) {
        return { success: false, error: `Request failed: ${(rawErr as Error).message} / ${(fetchErr as Error).message}` };
      }
    }

    if (responseStatus < 200 || responseStatus >= 300) {
      const errorDetail = responseText || '(empty response body)';
      console.error(`CLOB order error [HTTP ${responseStatus}]:`, errorDetail);
      return { success: false, error: `Order failed [${responseStatus}]: ${errorDetail}` };
    }

    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      return { success: false, error: `Invalid response: ${responseText}` };
    }

    if (result.orderID || result.orderId || result.success) {
      return { success: true, orderId: result.orderID || result.orderId || `order_${Date.now()}` };
    }
    return { success: false, error: result.error || 'Unknown error' };
  } catch (error: any) {
    console.error('Order signing error:', error);
    return { success: false, error: error.message };
  }
}

function decodeEncryptedPrivateKey(encrypted: string): string | null {
  try {
    const decoded = atob(encrypted);
    const [privateKey] = decoded.split('::');
    if (privateKey && privateKey.startsWith('0x') && privateKey.length === 66) {
      return privateKey;
    }
    return null;
  } catch {
    return null;
  }
}

interface LiveExecutionContext {
  wallet: any;
  config: any;
  clobProxyUrl: string;
  clobApi: string;
  funderAddress: string;
  usesProxyWallet: boolean;
  signatureType: number;
  walletType: "eoa" | "poly_proxy" | "gnosis_safe";
}

function getBuilderLocalCreds() {
  const key = Deno.env.get('POLYMARKET_BUILDER_API_KEY') || Deno.env.get('BUILDER_API_KEY') || '';
  const secret = Deno.env.get('POLYMARKET_BUILDER_SECRET') || Deno.env.get('BUILDER_SECRET') || '';
  const passphrase = Deno.env.get('POLYMARKET_BUILDER_PASSPHRASE')
    || Deno.env.get('BUILDER_PASSPHRASE')
    || Deno.env.get('BUILDER_PASS_PHRASE')
    || '';

  if (!key || !secret || !passphrase) {
    return null;
  }

  return { key, secret, passphrase };
}

async function loadLiveExecutionContext(
  supabase: any,
  userId: string,
  persistDerivedFunder = false
): Promise<LiveExecutionContext> {
  const context = await loadPolymarketAccountContext(supabase, userId, {
    persistResolvedFunder: persistDerivedFunder,
  });

  return {
    wallet: context.wallet,
    config: context.config,
    clobProxyUrl: context.clobProxyUrl,
    clobApi: context.clobApi,
    funderAddress: context.funderAddress,
    usesProxyWallet: context.usesProxyWallet,
    signatureType: context.signatureType,
    walletType: context.walletType,
  };
}

async function transferFeeDirect(wallet: any, feeAmountUnits: number): Promise<{ success: boolean; txHash?: string; error?: string }> {
  if (feeAmountUnits <= 0) return { success: true };

  try {
    const feeWallet = getFeeWallet();
    const ethers = await getEthers();
    const provider = new ethers.providers.JsonRpcProvider(POLYGON_RPC);
    const signer = wallet.connect(provider);
    const usdc = new ethers.Contract(
      USDC_ADDRESS,
      [
        'function transfer(address to, uint256 amount) external returns (bool)',
        'function balanceOf(address owner) external view returns (uint256)'
      ],
      signer
    );
    const amount = ethers.BigNumber.from(feeAmountUnits.toString());
    const balance = await usdc.balanceOf(wallet.address);

    if (balance.lt(amount)) {
      return {
        success: false,
        error: `Insufficient EOA USDC balance for fee transfer. Need ${(feeAmountUnits / 10 ** COLLATERAL_TOKEN_DECIMALS).toFixed(6)} USDC.`,
      };
    }

    const tx = await usdc.transfer(feeWallet, amount);
    const receipt = await tx.wait();
    return {
      success: true,
      txHash: receipt?.transactionHash || tx.hash,
    };
  } catch (error: any) {
    console.error('Direct fee transfer failed:', error);
    return { success: false, error: error.message };
  }
}

async function transferFeeViaRelayer(
  wallet: any,
  feeAmountUnits: number,
  feeType: FeeType,
  userId: string,
  signatureType: number,
  tradeId?: string,
  positionId?: string
): Promise<{ success: boolean; txHash?: string; error?: string }> {
  if (feeAmountUnits <= 0) return { success: true };

  const builderCreds = getBuilderLocalCreds();
  if (!builderCreds) {
    return {
      success: false,
      error: 'Missing Polymarket builder credentials. Set POLYMARKET_BUILDER_API_KEY, POLYMARKET_BUILDER_SECRET, and POLYMARKET_BUILDER_PASSPHRASE to charge live fees from proxy wallets.',
    };
  }

  try {
    const feeWallet = getFeeWallet();
    const { RelayClient, RelayerTxType, BuilderConfig } = await getPolymarketRelayerSdk();
    const ethers = await getEthers();
    const erc20Interface = new ethers.utils.Interface([
      'function transfer(address to, uint256 amount) external returns (bool)'
    ]);
    const calldata = erc20Interface.encodeFunctionData('transfer', [
      feeWallet,
      feeAmountUnits.toString(),
    ]);

    const relayerTxType = signatureType === 2
      ? RelayerTxType.SAFE
      : RelayerTxType.PROXY;

    const client = new RelayClient(
      POLYMARKET_RELAYER_URL,
      CHAIN_ID,
      wallet,
      new BuilderConfig({ localBuilderCreds: builderCreds }),
      relayerTxType
    );

    const metadata = [
      'degenscalper-fee',
      feeType,
      userId,
      tradeId || '',
      positionId || '',
      Date.now().toString(),
    ].join(':');

    const response = await client.execute([
      {
        to: USDC_ADDRESS,
        data: calldata,
        value: '0',
      }
    ], metadata);

    const result = await response.wait();
    if (!result) {
      return {
        success: false,
        error: `Relayer transaction ${response.transactionID} failed or timed out.`,
      };
    }

    return {
      success: true,
      txHash: result.transactionHash || response.transactionHash,
    };
  } catch (error: any) {
    console.error('Relayer fee transfer failed:', error);
    return { success: false, error: error.message };
  }
}

function clampPriceCents(price: number): number {
  return Math.min(99.99, Math.max(0.01, Number(price.toFixed(2))));
}

function getDirectionalOrderBookPrices(
  market: LiveMarket,
  direction: string,
): { midpointCents: number; bestBidCents: number; bestAskCents: number } {
  const upBestBid = Number(market.raw_data?.upBestBid ?? market.raw_data?.bestBid ?? 0);
  const upBestAsk = Number(market.raw_data?.upBestAsk ?? market.raw_data?.bestAsk ?? 0);
  const downBestBid = Number(
    market.raw_data?.downBestBid ??
    (upBestAsk > 0 ? (1 - upBestAsk) : 0),
  );
  const downBestAsk = Number(
    market.raw_data?.downBestAsk ??
    (upBestBid > 0 ? (1 - upBestBid) : 0),
  );

  if (direction === 'UP') {
    const midpointCents = Number(market.up_price);
    return {
      midpointCents,
      bestBidCents: upBestBid > 0 ? upBestBid * 100 : midpointCents,
      bestAskCents: upBestAsk > 0 ? upBestAsk * 100 : midpointCents,
    };
  }

  const midpointCents = Number(market.down_price);
  return {
    midpointCents,
    bestBidCents: downBestBid > 0 ? downBestBid * 100 : midpointCents,
    bestAskCents: downBestAsk > 0 ? downBestAsk * 100 : midpointCents,
  };
}

function determineLiveLimitPriceCents(
  config: any,
  market: LiveMarket,
  direction: string,
  side: 'BUY' | 'SELL',
): number {
  const executionConfig = side === 'BUY'
    ? config?.config_data?.trading?.buy_execution || config?.trading?.buy_execution
    : config?.config_data?.trading?.sell_execution || config?.trading?.sell_execution;

  const strategy = String(executionConfig?.pricing_strategy || (side === 'BUY' ? 'best_price' : 'cross_spread')).toLowerCase();
  const slippageCents = Math.max(0, Number(executionConfig?.slippage_cents ?? 0));
  const { midpointCents, bestBidCents, bestAskCents } = getDirectionalOrderBookPrices(market, direction);

  if (side === 'BUY') {
    if (strategy === 'cross_spread') {
      return clampPriceCents(bestAskCents + slippageCents);
    }

    if (strategy === 'midpoint') {
      return clampPriceCents(Math.max(midpointCents, bestAskCents) + slippageCents);
    }

    return clampPriceCents(bestAskCents + slippageCents);
  }

  if (strategy === 'cross_spread') {
    return clampPriceCents(bestBidCents - slippageCents);
  }

  if (strategy === 'midpoint') {
    return clampPriceCents(Math.min(midpointCents, bestBidCents) - slippageCents);
  }

  return clampPriceCents(bestBidCents - slippageCents);
}

function parseImmediateFill(
  response: any,
  side: 'BUY' | 'SELL',
): { orderId?: string; executedPriceCents?: number; executedSize?: number; txHash?: string; error?: string } {
  const toNumber = (value: unknown) => {
    const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? '0'));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const success = Boolean(response?.success);
  const status = String(response?.status || '').toLowerCase();

  if (!success || status !== 'matched') {
    if (success && status) {
      return {
        error: `Order was accepted with status "${response.status}", but it was not immediately matched.`,
      };
    }

    return {
      error: response?.errorMsg || response?.error || 'Polymarket rejected the order.',
    };
  }

  const makingAmount = toNumber(response?.makingAmount) / 10 ** COLLATERAL_TOKEN_DECIMALS;
  const takingAmount = toNumber(response?.takingAmount) / 10 ** COLLATERAL_TOKEN_DECIMALS;
  const executedSize = side === 'BUY' ? takingAmount : makingAmount;
  const executedPriceCents = side === 'BUY'
    ? (takingAmount > 0 ? (makingAmount / takingAmount) * 100 : undefined)
    : (makingAmount > 0 ? (takingAmount / makingAmount) * 100 : undefined);

  return {
    orderId: response?.orderID || response?.orderId,
    executedPriceCents,
    executedSize,
    txHash: Array.isArray(response?.transactionsHashes) ? response.transactionsHashes[0] : undefined,
  };
}

async function executeLiveOrder(
  supabase: any,
  userId: string,
  market: LiveMarket,
  tokenId: string,
  direction: string,
  side: 'BUY' | 'SELL',
  size: number
): Promise<{ success: boolean; orderId?: string; executedPriceCents?: number; executedSize?: number; txHash?: string; error?: string }> {
  let liveContext: LiveExecutionContext;
  try {
    liveContext = await loadLiveExecutionContext(supabase, userId, true);
  } catch (error: any) {
    return { success: false, error: error.message };
  }

  const { config, clobProxyUrl } = liveContext;

  console.log(
    `[executeLiveOrder] wallet=${liveContext.wallet.address} funder=${liveContext.funderAddress} signatureType=${liveContext.signatureType} proxy=${clobProxyUrl || 'direct'}`,
  );

  if (clobProxyUrl) {
    const proxyCheck = await validateProxyHeadersShared(clobProxyUrl);
    if (!proxyCheck.ok) {
      return { success: false, error: proxyCheck.error || 'Proxy validation failed' };
    }
  }

  if (!liveContext.usesProxyWallet) {
    try {
      await ensureAllowances(liveContext.wallet, supabase, userId);
    } catch (allowanceErr: any) {
      console.warn(`[executeLiveOrder] Allowance setup warning: ${allowanceErr.message}`);
    }
  }

  let limitPriceCents = determineLiveLimitPriceCents(config, market, direction, side);

  const submitOrder = async (forceFreshCreds = false) => {
    const creds = await loadOrCreateApiCreds(supabase, userId, liveContext, {
      forceFresh: forceFreshCreds,
    });
    const { client, sdk } = await createPolymarketClobClient(liveContext, creds);
    let executionMarket = market;
    const hasBestBid = direction === 'UP'
      ? Number(market.raw_data?.upBestBid ?? market.raw_data?.bestBid ?? 0) > 0
      : Number(market.raw_data?.downBestBid ?? 0) > 0;
    const hasBestAsk = direction === 'UP'
      ? Number(market.raw_data?.upBestAsk ?? market.raw_data?.bestAsk ?? 0) > 0
      : Number(market.raw_data?.downBestAsk ?? 0) > 0;

    if (!hasBestBid || !hasBestAsk) {
      try {
        const orderBook = await client.getOrderBook(tokenId);
        const refreshedBestBid = Number(orderBook?.bids?.[0]?.price || 0);
        const refreshedBestAsk = Number(orderBook?.asks?.[0]?.price || 0);
        executionMarket = {
          ...market,
          raw_data: {
            ...(market.raw_data || {}),
            ...(direction === 'UP'
              ? {
                  bestBid: refreshedBestBid || Number(market.raw_data?.bestBid || 0),
                  bestAsk: refreshedBestAsk || Number(market.raw_data?.bestAsk || 0),
                  upBestBid: refreshedBestBid || Number(market.raw_data?.upBestBid ?? market.raw_data?.bestBid ?? 0),
                  upBestAsk: refreshedBestAsk || Number(market.raw_data?.upBestAsk ?? market.raw_data?.bestAsk ?? 0),
                }
              : {
                  downBestBid: refreshedBestBid || Number(market.raw_data?.downBestBid || 0),
                  downBestAsk: refreshedBestAsk || Number(market.raw_data?.downBestAsk || 0),
                }),
            negRisk: typeof market.raw_data?.negRisk === 'boolean'
              ? market.raw_data.negRisk
              : Boolean(orderBook?.neg_risk),
          },
        };
      } catch (orderBookError: any) {
        console.warn(`[executeLiveOrder] Failed to refresh order book for ${tokenId}: ${orderBookError.message}`);
      }
    }

    limitPriceCents = determineLiveLimitPriceCents(config, executionMarket, direction, side);
    const tickSize = await client.getTickSize(tokenId);
    const negRisk = typeof executionMarket.raw_data?.negRisk === 'boolean'
      ? executionMarket.raw_data.negRisk
      : await client.getNegRisk(tokenId);

    const response = await client.createAndPostOrder(
      {
        tokenID: tokenId,
        price: limitPriceCents / 100,
        size,
        side: side === 'BUY' ? sdk.Side.BUY : sdk.Side.SELL,
      },
      { tickSize, negRisk },
      sdk.OrderType.FOK,
    );

    return parseImmediateFill(response, side);
  };

  try {
    let fill = await submitOrder(false);

    if (fill.error && /401|unauthorized|api key|signature/i.test(fill.error)) {
      await clearApiCreds(supabase, userId);
      fill = await submitOrder(true);
    }

    if (fill.error) {
      return {
        success: false,
        error: `${fill.error} | side=${side} token=${tokenId} limit=${limitPriceCents.toFixed(2)}c`,
      };
    }

    return {
      success: true,
      orderId: fill.orderId,
      executedPriceCents: fill.executedPriceCents,
      executedSize: fill.executedSize,
      txHash: fill.txHash,
    };
  } catch (error: any) {
    return {
      success: false,
      error: `${error.message || 'Unknown live-order error'} | side=${side} token=${tokenId} limit=${limitPriceCents.toFixed(2)}c`,
    };
  }
}

function normalizeMarketType(type: string): string {
  return type.toLowerCase().replace('m', 'm').replace('h', 'h');
}

interface TriggerCheck {
  field: string;
  passed: boolean;
  detail: string;
}

function evaluateBuyTriggerDetailed(trigger: BuyTrigger, market: LiveMarket): { passed: boolean; checks: TriggerCheck[] } {
  const checks: TriggerCheck[] = [];
  const marketTypeNorm = normalizeMarketType(market.market_type);
  const triggerTypes = trigger.market_types?.map(t => normalizeMarketType(t)) || [];

  if (triggerTypes.length > 0) {
    const passed = triggerTypes.includes(marketTypeNorm);
    checks.push({ field: 'market_types', passed, detail: `${marketTypeNorm} ${passed ? 'in' : 'not in'} [${triggerTypes.join(',')}]` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.assets && trigger.assets.length > 0) {
    const passed = trigger.assets.some(a => a.toUpperCase() === market.asset.toUpperCase());
    checks.push({ field: 'assets', passed, detail: `${market.asset} ${passed ? 'in' : 'not in'} [${trigger.assets.join(',')}]` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.time_left_min !== undefined) {
    const passed = market.time_left >= trigger.time_left_min;
    checks.push({ field: 'time_left_min', passed, detail: `${market.time_left}s ${passed ? '>=' : '<'} ${trigger.time_left_min}s` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.time_left_max !== undefined) {
    const passed = market.time_left <= trigger.time_left_max;
    checks.push({ field: 'time_left_max', passed, detail: `${market.time_left}s ${passed ? '<=' : '>'} ${trigger.time_left_max}s` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.rev_prob_max !== undefined) {
    const passed = market.reversal_prob <= trigger.rev_prob_max;
    checks.push({ field: 'rev_prob_max', passed, detail: `${(market.reversal_prob * 100).toFixed(1)}% ${passed ? '<=' : '>'} ${(trigger.rev_prob_max * 100).toFixed(1)}%` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.rev_prob_min !== undefined) {
    const passed = market.reversal_prob >= trigger.rev_prob_min;
    checks.push({ field: 'rev_prob_min', passed, detail: `${(market.reversal_prob * 100).toFixed(1)}% ${passed ? '>=' : '<'} ${(trigger.rev_prob_min * 100).toFixed(1)}%` });
    if (!passed) return { passed: false, checks };
  }

  const priceToCheck = market.direction === 'UP' ? market.up_price : market.down_price;

  if (trigger.price_max !== undefined) {
    const passed = priceToCheck <= trigger.price_max;
    checks.push({ field: 'price_max', passed, detail: `${priceToCheck.toFixed(1)}c ${passed ? '<=' : '>'} ${trigger.price_max}c` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.price_min !== undefined) {
    const passed = priceToCheck >= trigger.price_min;
    checks.push({ field: 'price_min', passed, detail: `${priceToCheck.toFixed(1)}c ${passed ? '>=' : '<'} ${trigger.price_min}c` });
    if (!passed) return { passed: false, checks };
  }

  const pctChange = Math.abs(market.percent_diff);

  if (trigger.pct_change_min !== undefined) {
    const passed = pctChange >= trigger.pct_change_min;
    checks.push({ field: 'pct_change_min', passed, detail: `${pctChange.toFixed(3)} ${passed ? '>=' : '<'} ${trigger.pct_change_min}` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.pct_change_max !== undefined) {
    const passed = pctChange <= trigger.pct_change_max;
    checks.push({ field: 'pct_change_max', passed, detail: `${pctChange.toFixed(3)} ${passed ? '<=' : '>'} ${trigger.pct_change_max}` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.quartiles && trigger.quartiles.length > 0) {
    const passed = trigger.quartiles.includes(market.quartile);
    checks.push({ field: 'quartiles', passed, detail: `Q${market.quartile} ${passed ? 'in' : 'not in'} [${trigger.quartiles.join(',')}]` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.require_price_above_target) {
    const passed = market.direction === 'UP'
      ? market.crypto_price > market.target_price
      : market.crypto_price < market.target_price;
    checks.push({ field: 'price_favors_direction', passed, detail: `crypto=$${market.crypto_price.toFixed(2)} ${market.direction === 'UP' ? (passed ? '>' : '<=') : (passed ? '<' : '>=')} target=$${market.target_price.toFixed(2)}` });
    if (!passed) return { passed: false, checks };
  }

  if (trigger.require_price_vs_prob_margin) {
    const margin = 100 - priceToCheck;
    const requiredMargin = market.reversal_prob * 100;
    const passed = margin > requiredMargin;
    checks.push({ field: 'prob_margin', passed, detail: `margin=${margin.toFixed(1)} ${passed ? '>' : '<='} revProb=${requiredMargin.toFixed(1)}` });
    if (!passed) return { passed: false, checks };
  }

  return { passed: true, checks };
}

function evaluateBuyTriggers(triggers: BuyTrigger[], market: LiveMarket): { shouldBuy: boolean; triggerIndex: number; allResults: { triggerIdx: number; passed: boolean; checks: TriggerCheck[] }[] } {
  const allResults: { triggerIdx: number; passed: boolean; checks: TriggerCheck[] }[] = [];

  for (let i = 0; i < triggers.length; i++) {
    const result = evaluateBuyTriggerDetailed(triggers[i], market);
    allResults.push({ triggerIdx: i, passed: result.passed, checks: result.checks });
    if (result.passed) {
      return { shouldBuy: true, triggerIndex: i, allResults };
    }
  }
  return { shouldBuy: false, triggerIndex: -1, allResults };
}

function evaluateSellTriggerDetailed(trigger: SellTrigger, market: LiveMarket, position: any): { passed: boolean; reason: string; checks: TriggerCheck[] } {
  const checks: TriggerCheck[] = [];
  const reasons: string[] = [];
  const marketTypeNorm = normalizeMarketType(market.market_type);
  const triggerTypes = trigger.market_types?.map(t => normalizeMarketType(t)) || [];

  if (triggerTypes.length > 0) {
    const passed = triggerTypes.includes(marketTypeNorm);
    checks.push({ field: 'market_types', passed, detail: `${marketTypeNorm} ${passed ? 'in' : 'not in'} [${triggerTypes.join(',')}]` });
    if (!passed) return { passed: false, reason: '', checks };
  }

  if (trigger.assets && trigger.assets.length > 0) {
    const passed = trigger.assets.some(a => a.toUpperCase() === market.asset.toUpperCase());
    checks.push({ field: 'assets', passed, detail: `${market.asset} ${passed ? 'in' : 'not in'} [${trigger.assets.join(',')}]` });
    if (!passed) return { passed: false, reason: '', checks };
  }

  if (trigger.time_left_min !== undefined) {
    const passed = market.time_left >= trigger.time_left_min;
    checks.push({ field: 'time_left_min', passed, detail: `${market.time_left}s ${passed ? '>=' : '<'} ${trigger.time_left_min}s` });
    if (!passed) return { passed: false, reason: '', checks };
  }

  if (trigger.quartiles && trigger.quartiles.length > 0) {
    const passed = trigger.quartiles.includes(market.quartile);
    checks.push({ field: 'quartiles', passed, detail: `Q${market.quartile} ${passed ? 'in' : 'not in'} [${trigger.quartiles.join(',')}]` });
    if (!passed) return { passed: false, reason: '', checks };
  }

  if (trigger.require_price_below_target) {
    const priceIsBelowTarget = position.direction === 'UP'
      ? market.crypto_price < market.target_price
      : market.crypto_price > market.target_price;
    checks.push({ field: 'price_below_target', passed: priceIsBelowTarget, detail: `crypto=$${market.crypto_price.toFixed(2)} ${position.direction === 'UP' ? (priceIsBelowTarget ? '<' : '>=') : (priceIsBelowTarget ? '>' : '<=')} target=$${market.target_price.toFixed(2)}` });
    if (!priceIsBelowTarget) return { passed: false, reason: '', checks };
    reasons.push('Price crossed against bet');
  }

  if (trigger.rev_prob_min !== undefined) {
    const passed = market.reversal_prob >= trigger.rev_prob_min;
    checks.push({ field: 'rev_prob_min', passed, detail: `${(market.reversal_prob * 100).toFixed(1)}% ${passed ? '>=' : '<'} ${(trigger.rev_prob_min * 100).toFixed(1)}%` });
    if (!passed) return { passed: false, reason: '', checks };
    reasons.push('Reversal probability spike');
  }

  const currentPrice = position.direction === 'UP' ? market.up_price : market.down_price;
  const priceDiffCents = currentPrice - position.entry_price;
  const priceDiffPct = (priceDiffCents / position.entry_price);

  const hasStopLoss = trigger.stop_loss_cents !== undefined || trigger.stop_loss_pct !== undefined;
  const hasTakeProfit = trigger.take_profit_cents !== undefined || trigger.take_profit_pct !== undefined;
  const hasPriceExitConditions = hasStopLoss || hasTakeProfit;

  let stopLossHit = false;
  let takeProfitHit = false;

  if (trigger.stop_loss_cents !== undefined) {
    const passed = priceDiffCents <= -trigger.stop_loss_cents;
    checks.push({ field: 'stop_loss_cents', passed, detail: `diff=${priceDiffCents.toFixed(1)}c ${passed ? '<=' : '>'} -${trigger.stop_loss_cents}c` });
    if (passed) stopLossHit = true;
  }

  if (trigger.stop_loss_pct !== undefined) {
    const passed = priceDiffPct <= -trigger.stop_loss_pct;
    checks.push({ field: 'stop_loss_pct', passed, detail: `diff=${(priceDiffPct * 100).toFixed(1)}% ${passed ? '<=' : '>'} -${(trigger.stop_loss_pct * 100).toFixed(1)}%` });
    if (passed) stopLossHit = true;
  }

  if (trigger.take_profit_cents !== undefined) {
    const passed = priceDiffCents >= trigger.take_profit_cents;
    checks.push({ field: 'take_profit_cents', passed, detail: `diff=${priceDiffCents.toFixed(1)}c ${passed ? '>=' : '<'} ${trigger.take_profit_cents}c` });
    if (passed) takeProfitHit = true;
  }

  if (trigger.take_profit_pct !== undefined) {
    const passed = priceDiffPct >= trigger.take_profit_pct;
    checks.push({ field: 'take_profit_pct', passed, detail: `diff=${(priceDiffPct * 100).toFixed(1)}% ${passed ? '>=' : '<'} ${(trigger.take_profit_pct * 100).toFixed(1)}%` });
    if (passed) takeProfitHit = true;
  }

  if (hasPriceExitConditions) {
    if (!stopLossHit && !takeProfitHit) {
      return { passed: false, reason: '', checks };
    }
    if (stopLossHit) reasons.push('Stop loss hit');
    if (takeProfitHit) reasons.push('Take profit hit');
  }

  const reason = reasons.length > 0 ? reasons.join(' + ') : 'All criteria met';
  return { passed: true, reason, checks };
}

function evaluateSellTriggers(triggers: SellTrigger[], market: LiveMarket, position: any): { shouldSell: boolean; triggerIndex: number; reason: string; allResults: { triggerIdx: number; passed: boolean; reason: string; checks: TriggerCheck[] }[] } {
  const allResults: { triggerIdx: number; passed: boolean; reason: string; checks: TriggerCheck[] }[] = [];

  for (let i = 0; i < triggers.length; i++) {
    const result = evaluateSellTriggerDetailed(triggers[i], market, position);
    allResults.push({ triggerIdx: i, passed: result.passed, reason: result.reason, checks: result.checks });
    if (result.passed) {
      return { shouldSell: true, triggerIndex: i, reason: result.reason, allResults };
    }
  }
  return { shouldSell: false, triggerIndex: -1, reason: '', allResults };
}

function formatTriggerAnalysis(type: 'BUY' | 'SELL', market: LiveMarket, allResults: { triggerIdx: number; passed: boolean; checks: TriggerCheck[]; reason?: string }[]): string {
  const label = `${market.asset} ${market.market_type} ${market.direction}`;

  const matched = allResults.find(r => r.passed);
  if (matched) {
    const fields = matched.checks.filter(c => c.passed).map(c => c.field).join(', ');
    return `${type} ${label}: TRIGGERED T#${matched.triggerIdx + 1} (${fields})`;
  }

  let best: { triggerIdx: number; met: number; total: number; failField: string; failDetail: string } | null = null;
  for (const r of allResults) {
    const passed = r.checks.filter(c => c.passed).length;
    const total = r.checks.length;
    const fail = r.checks.find(c => !c.passed);
    if (!best || passed > best.met || (passed === best.met && total > best.total)) {
      best = { triggerIdx: r.triggerIdx, met: passed, total, failField: fail?.field || '', failDetail: fail?.detail || '' };
    }
  }

  if (!best || best.met === 0) {
    return `${type} ${label}: No matching triggers (${allResults.length} checked)`;
  }

  return `${type} ${label}: Best T#${best.triggerIdx + 1} ${best.met}/${best.total} met, blocked by ${best.failField} (${best.failDetail})`;
}

let lastAnalysisLogTime = 0;
const ANALYSIS_LOG_INTERVAL_MS = 30000;
const SIMULATION_MODE_BALANCE_KEYS: Record<RuntimeMode, { initial: string; current: string }> = {
  dry_run: {
    initial: 'dry_run_initial_balance',
    current: 'current_dry_balance',
  },
  shadow: {
    initial: 'shadow_initial_balance',
    current: 'current_shadow_balance',
  },
  canary: {
    initial: 'dry_run_initial_balance',
    current: 'current_dry_balance',
  },
  live: {
    initial: 'dry_run_initial_balance',
    current: 'current_dry_balance',
  },
};

function calculateTradeSize(config: any, runtimeMode: RuntimeMode, isDryRun: boolean, priceInCents: number): number {
  if (isDryRun && runtimeMode !== 'shadow') {
    const sizeType = config.trading?.dry_trade_size_type || 'fixed';
    if (sizeType === 'percent') {
      const pct = config.trading?.dry_trade_size_percent || 5;
      const balance = getCurrentSimulationAvailableBalance(config, runtimeMode);
      const investmentAmount = balance * (pct / 100);
      const pricePerContract = priceInCents / 100;
      const contracts = Math.floor(investmentAmount / pricePerContract);
      return Math.max(1, contracts);
    }
    return config.trading?.dry_trade_size || config.execution?.trade_size || 10;
  }

  const sizeType = config.execution?.trade_size_type || 'fixed';
  if (sizeType === 'percent') {
    if (runtimeMode === 'shadow') {
      const pct = config.execution?.trade_size_percent || 5;
      const balance = getCurrentSimulationAvailableBalance(config, runtimeMode);
      const investmentAmount = balance * (pct / 100);
      const pricePerContract = priceInCents / 100;
      const contracts = Math.floor(investmentAmount / pricePerContract);
      return Math.max(1, contracts);
    }
    return -1;
  }
  return config.execution?.trade_size || 10;
}

async function getPolymarketBalance(supabase: any, userId: string, clobProxyUrl?: string): Promise<number | null> {
  try {
    const liveContext = await loadLiveExecutionContext(supabase, userId, true);

    if (clobProxyUrl && liveContext.clobProxyUrl && clobProxyUrl !== liveContext.clobProxyUrl) {
      liveContext.clobProxyUrl = clobProxyUrl;
      liveContext.clobApi = clobProxyUrl;
    }

    if (liveContext.clobProxyUrl) {
      const proxyCheck = await validateProxyHeadersShared(liveContext.clobProxyUrl);
      if (!proxyCheck.ok) {
        throw new Error(proxyCheck.error || 'Proxy validation failed');
      }
    }

    const snapshot = await fetchAuthenticatedBalanceSnapshot(supabase, userId, liveContext);
    return snapshot.availableBalance;
  } catch (error: any) {
    console.warn(`[getPolymarketBalance] ${error.message}`);
    return null;
  }
}

function getSimulationInitialBalance(config: any, runtimeMode: RuntimeMode): number {
  const balanceKeys = SIMULATION_MODE_BALANCE_KEYS[runtimeMode] || SIMULATION_MODE_BALANCE_KEYS.dry_run;
  const value = Number(config?.mode?.[balanceKeys.initial] ?? 1000);
  return Number.isFinite(value) ? value : 1000;
}

function getCurrentSimulationAvailableBalance(config: any, runtimeMode: RuntimeMode): number {
  const balanceKeys = SIMULATION_MODE_BALANCE_KEYS[runtimeMode] || SIMULATION_MODE_BALANCE_KEYS.dry_run;
  const fallback = getSimulationInitialBalance(config, runtimeMode);
  const value = Number(config?.mode?.[balanceKeys.current] ?? fallback);
  return Number.isFinite(value) ? value : fallback;
}

async function calculateSimulationBalance(
  supabase: any,
  userId: string,
  availableBalance: number,
  runtimeMode: RuntimeMode,
): Promise<{ total: number; available: number; locked: number }> {
  const { data: activePositions } = await supabase
    .from('positions')
    .select('entry_price, quantity')
    .eq('user_id', userId)
    .eq('is_active', true)
    .eq('runtime_mode', runtimeMode);

  let locked = 0;
  if (activePositions) {
    locked = activePositions.reduce(
      (sum: number, pos: any) => sum + ((pos.entry_price / 100) * pos.quantity), 0
    );
  }

  const available = Math.max(0, Number.isFinite(availableBalance) ? availableBalance : 0);
  const total = available + locked;

  return { total, available, locked };
}

async function syncSimulationAvailableBalance(
  supabase: any,
  userId: string,
  config: any,
  runtimeMode: RuntimeMode,
  nextAvailableBalance?: number,
): Promise<{ total: number; available: number; locked: number }> {
  const balanceKeys = SIMULATION_MODE_BALANCE_KEYS[runtimeMode] || SIMULATION_MODE_BALANCE_KEYS.dry_run;
  const balanceInfo = await calculateSimulationBalance(
    supabase,
    userId,
    nextAvailableBalance ?? getCurrentSimulationAvailableBalance(config, runtimeMode),
    runtimeMode,
  );

  config.mode = {
    ...(config.mode || {}),
    [balanceKeys.current]: balanceInfo.available,
  };

  await supabase
    .from('trading_configs')
    .update({
      config_data: {
        ...config,
        mode: config.mode,
      },
      runtime_mode: runtimeMode,
    })
    .eq('user_id', userId);

  return balanceInfo;
}

async function incrementSessionMetric(
  supabase: any,
  botSessionId: string,
  field: 'shadow_skip_count' | 'canary_rejection_count',
): Promise<void> {
  try {
    const { data: row } = await supabase
      .from('bot_sessions')
      .select(field)
      .eq('id', botSessionId)
      .maybeSingle();

    const nextValue = Number(row?.[field] || 0) + 1;
    await supabase
      .from('bot_sessions')
      .update({ [field]: nextValue })
      .eq('id', botSessionId);
  } catch (error) {
    console.warn(`[trading-worker] Failed to increment ${field} for ${botSessionId}:`, error);
  }
}

function getRuntimeOrderPrefix(runtimeMode: RuntimeMode): string {
  switch (runtimeMode) {
    case 'dry_run':
      return 'dry';
    case 'shadow':
      return 'shadow';
    case 'canary':
      return 'canary';
    case 'live':
    default:
      return 'live';
  }
}

function getRuntimeLogPrefix(runtimeMode: RuntimeMode): string {
  return `[${getRuntimeModeLabel(runtimeMode).toUpperCase()}]`;
}

function buildRuntimeTaggedMessage(runtimeMode: RuntimeMode, message: string): string {
  return `${getRuntimeLogPrefix(runtimeMode)} ${message}`;
}

async function calculateDryRunBalance(
  supabase: any,
  userId: string,
  availableBalance: number,
): Promise<{ total: number; available: number; locked: number }> {
  return calculateSimulationBalance(supabase, userId, availableBalance, 'dry_run');
}

function getCurrentDryRunAvailableBalance(config: any): number {
  return getCurrentSimulationAvailableBalance(config, 'dry_run');
}

async function syncDryRunAvailableBalance(
  supabase: any,
  userId: string,
  config: any,
  nextAvailableBalance?: number,
): Promise<{ total: number; available: number; locked: number }> {
  return syncSimulationAvailableBalance(supabase, userId, config, 'dry_run', nextAvailableBalance);
}

async function getResolvedRuntimeModeForUser(
  supabase: any,
  userId: string,
  config: any,
  runtimeModeOverride?: string | null,
): Promise<ReturnType<typeof resolveRuntimeMode>> {
  if (runtimeModeOverride) {
    return resolveRuntimeMode({
      ...(config || {}),
      runtime_mode: runtimeModeOverride,
    }, userId);
  }

  const { data: configRow } = await supabase
    .from('trading_configs')
    .select('dry_run, runtime_mode')
    .eq('user_id', userId)
    .maybeSingle();

  return resolveRuntimeMode({
    ...(config || {}),
    dry_run: configRow?.dry_run,
    runtime_mode: configRow?.runtime_mode,
  }, userId);
}

async function processTradingCycle(supabase: any, userId: string, config: any, botSessionId: string) {
  try {
    const { data: sessionRecord } = await supabase
      .from('bot_sessions')
      .select('runtime_mode')
      .eq('id', botSessionId)
      .maybeSingle();

    const resolvedMode = await getResolvedRuntimeModeForUser(
      supabase,
      userId,
      config,
      sessionRecord?.runtime_mode || null,
    );
    const runtimeMode = resolvedMode.kind;
    const runtimeLogPrefix = getRuntimeLogPrefix(runtimeMode);
    const isDryRun = resolvedMode.isSimulation;
    const buyTriggers: BuyTrigger[] = config.trading?.buy_triggers || [];
    const sellTriggers: SellTrigger[] = config.trading?.sell_triggers || [];

    const { data: liveMarkets } = await supabase
      .from('live_market_data')
      .select('*')
      .eq('bot_session_id', botSessionId)
      .eq('is_active', true);
    const activeLiveMarkets = (liveMarkets || []) as LiveMarket[];

    const { data: existingPositions } = await supabase
      .from('positions')
      .select('market_id, asset, market_type, entry_price, quantity')
      .eq('user_id', userId)
      .eq('is_active', true)
      .eq('runtime_mode', runtimeMode);

    const positionKeys = new Set((existingPositions || []).map((p: any) =>
      `${p.asset}-${p.market_type}`.toLowerCase()
    ));

    let cycleLockedAmount = 0;
    let initialBalanceInfo: { total: number; available: number; locked: number } | null = null;
    let liveAvailableBalance: number | null = null;

    if (isDryRun) {
      initialBalanceInfo = await calculateSimulationBalance(
        supabase,
        userId,
        getCurrentSimulationAvailableBalance(config, runtimeMode),
        runtimeMode,
      );
    } else {
      liveAvailableBalance = await getPolymarketBalance(supabase, userId);
      if (liveAvailableBalance === null) {
        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: 'warning',
          message: buildRuntimeTaggedMessage(runtimeMode, 'Could not fetch the current Polymarket balance. Live buy checks will be skipped until balance access recovers.'),
        });
      }
    }

    const now = Date.now();
    const shouldLogAnalysis = (now - lastAnalysisLogTime) >= ANALYSIS_LOG_INTERVAL_MS;
    const analysisLogs: string[] = [];

    for (const market of activeLiveMarkets) {
      const marketKey = `${market.asset}-${market.market_type}`.toLowerCase();
      if (positionKeys.has(marketKey)) {
        continue;
      }

      const { shouldBuy, triggerIndex, allResults } = evaluateBuyTriggers(buyTriggers, market);

      if (shouldLogAnalysis && allResults.length > 0) {
        analysisLogs.push(formatTriggerAnalysis('BUY', market, allResults));
      }

      if (shouldBuy) {
        let priceToUse = market.direction === 'UP' ? market.up_price : market.down_price;
        let tradeSize = calculateTradeSize(config, runtimeMode, isDryRun, priceToUse);
        const effectiveLiveAvailable = liveAvailableBalance !== null
          ? Math.max(0, liveAvailableBalance - cycleLockedAmount)
          : null;

        if (!isDryRun && tradeSize === -1) {
          if (effectiveLiveAvailable && effectiveLiveAvailable > 0) {
            const pct = config.execution?.trade_size_percent || 5;
            const investmentBudget = effectiveLiveAvailable * (pct / 100);
            const maxNotional = investmentBudget / (1 + FEE_PERCENTAGE);
            const pricePerContract = priceToUse / 100;
            tradeSize = Math.max(0, Math.floor(maxNotional / pricePerContract));
          } else {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'warning',
              message: buildRuntimeTaggedMessage(runtimeMode, `Could not fetch Polymarket balance for ${market.asset} ${market.direction}; skipping live buy until balance access recovers.`)
            });
            tradeSize = 0;
          }
        }

        if (tradeSize <= 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'warning',
            message: buildRuntimeTaggedMessage(runtimeMode, `Skipping ${market.asset} ${market.direction}: no available balance for the configured live position size.`)
          });
          continue;
        }

        let invested = (priceToUse / 100) * tradeSize;
        if (!isDryRun) {
          if (effectiveLiveAvailable === null) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'warning',
              message: buildRuntimeTaggedMessage(runtimeMode, `Skipping ${market.asset} ${market.direction}: live balance could not be verified for this cycle.`)
            });
            continue;
          }

          const estimatedFee = calculateFeeAmount(invested).feeAmount;
          const requiredBalance = invested + estimatedFee;
          if (requiredBalance > effectiveLiveAvailable + 1e-9) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'warning',
              message: buildRuntimeTaggedMessage(runtimeMode, `Skipping ${market.asset} ${market.direction}: insufficient live balance. Required $${requiredBalance.toFixed(2)} including fees, available $${effectiveLiveAvailable.toFixed(2)}.`)
            });
            continue;
          }
        }

        let orderId = `${getRuntimeOrderPrefix(runtimeMode)}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        let dryRunAvailableBeforeBuy: number | null = null;

        if (isDryRun) {
          const estimatedBuyFee = calculateFeeAmount(invested).feeAmount;
          const requiredSimulationBalance = invested + estimatedBuyFee;
          if (!initialBalanceInfo) {
            initialBalanceInfo = await calculateSimulationBalance(
              supabase,
              userId,
              getCurrentSimulationAvailableBalance(config, runtimeMode),
              runtimeMode,
            );
          }

          dryRunAvailableBeforeBuy = initialBalanceInfo.available;
          const effectiveAvailable = dryRunAvailableBeforeBuy;

          if (requiredSimulationBalance > effectiveAvailable + 1e-9) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'warning',
              message: buildRuntimeTaggedMessage(runtimeMode, `Insufficient ${resolvedMode.isShadow ? 'shadow' : 'paper'} balance for ${market.asset} ${market.direction}. Required: $${requiredSimulationBalance.toFixed(2)} including fees, Available: $${effectiveAvailable.toFixed(2)}`)
            });
            continue;
          }
        } else {
          if (resolvedMode.isCanary) {
            const { data: canaryPositions } = await supabase
              .from('positions')
              .select('entry_price, quantity')
              .eq('user_id', userId)
              .eq('runtime_mode', runtimeMode)
              .eq('is_active', true);

            const { data: recentCanaryOrders } = await supabase
              .from('trades')
              .select('id')
              .eq('user_id', userId)
              .eq('runtime_mode', runtimeMode)
              .eq('side', 'BUY')
              .gte('created_at', new Date(Date.now() - 60_000).toISOString());

            const currentExposure = (canaryPositions || []).reduce(
              (sum: number, position: any) => sum + ((Number(position.entry_price || 0) / 100) * Number(position.quantity || 0)),
              0,
            );
            const canaryCandidate = {
              asset: market.asset,
              marketType: market.market_type,
              marketId: market.market_id,
              slug: market.raw_data?.slug || null,
              tradeSize,
              notional: invested,
              activePositions: canaryPositions?.length || 0,
              currentExposure,
              ordersLastMinute: recentCanaryOrders?.length || 0,
            };
            const canaryGuard = evaluateLiveSideEffectGuard(resolvedMode, canaryCandidate);
            const canaryReasons = canaryGuard.reasons.length > 0
              ? canaryGuard.reasons
              : evaluateCanaryCandidate(resolvedMode, canaryCandidate);

            if (canaryReasons.length > 0) {
              await incrementSessionMetric(supabase, botSessionId, 'canary_rejection_count');
              await supabase.from('bot_logs').insert({
                user_id: userId,
                runtime_mode: runtimeMode,
                log_type: 'warning',
                message: buildRuntimeTaggedMessage(runtimeMode, `Canary blocked ${market.asset} ${market.direction}: ${canaryReasons.join('; ')}`),
              });
              continue;
            }
          }

          const tokenId = getTokenIdForDirection((market as any).raw_data, market.direction);

          if (!tokenId) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'error',
              message: buildRuntimeTaggedMessage(runtimeMode, `No token ID found for ${market.asset} ${market.direction} - cannot execute live trade`)
            });
            continue;
          }

          const liveOrderResult = await executeLiveOrder(
            supabase,
            userId,
            market,
            tokenId,
            market.direction,
            'BUY',
            tradeSize
          );

          if (!liveOrderResult.success) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'error',
              message: buildRuntimeTaggedMessage(runtimeMode, `LIVE BUY FAILED for ${market.asset} ${market.direction}: ${liveOrderResult.error}`)
            });
            continue;
          }

          tradeSize = liveOrderResult.executedSize || tradeSize;
          priceToUse = liveOrderResult.executedPriceCents || priceToUse;
          invested = (priceToUse / 100) * tradeSize;
          orderId = liveOrderResult.orderId || orderId;
          cycleLockedAmount += invested + calculateFeeAmount(invested).feeAmount;
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'success',
            message: buildRuntimeTaggedMessage(runtimeMode, `LIVE ORDER MATCHED: ${market.asset} ${market.direction} @ ${priceToUse.toFixed(2)}c | ${tradeSize.toFixed(4)} shares | Order ID: ${orderId}${liveOrderResult.txHash ? ` | TX: ${liveOrderResult.txHash}` : ''}`)
          });
        }

        if (resolvedMode.isShadow) {
          await incrementSessionMetric(supabase, botSessionId, 'shadow_skip_count');
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `Shadow skipped live BUY execution for ${market.asset} ${market.direction}. Would invest $${invested.toFixed(2)} at ${priceToUse.toFixed(2)}c. Reason: shadow mode blocks live side effects.`),
          });
        }

        const marketEndTime = resolveLiveMarketEndTime(market);

        const { data: insertedPosition, error: insertedPositionError } = await supabase.from('positions').insert({
          user_id: userId,
          market_id: market.market_id,
          asset: market.asset,
          market_type: market.market_type,
          direction: market.direction,
          quantity: tradeSize,
          entry_price: priceToUse,
          current_price: priceToUse,
          target_price: market.target_price || market.opening_price || 0,
          opening_price: market.opening_price || market.crypto_price || 0,
          entry_asset_price: market.crypto_price || null,
          entry_reversal_prob: Number.isFinite(Number(market.reversal_prob)) ? market.reversal_prob : null,
          entry_time_left: Number.isFinite(Number(market.time_left)) ? market.time_left : null,
          is_active: true,
          is_dry_run: isDryRun,
          runtime_mode: runtimeMode,
          order_id: orderId,
          market_end_time: marketEndTime.toISOString(),
        }).select('id').single();

        if (insertedPositionError || !insertedPosition) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'error',
            message: buildRuntimeTaggedMessage(runtimeMode, `Failed to record position for ${market.asset} ${market.direction}: ${insertedPositionError?.message || 'Unknown insert error'}`)
          });
          continue;
        }

        const { data: tradeData, error: tradeInsertError } = await supabase.from('trades').insert({
          user_id: userId,
          market_id: market.market_id,
          position_id: insertedPosition.id,
          asset: market.asset,
          market_type: market.market_type,
          direction: market.direction,
          side: 'BUY',
          price: priceToUse,
          quantity: tradeSize,
          status: 'FILLED',
          is_dry_run: isDryRun,
          runtime_mode: runtimeMode,
          order_id: orderId,
          trigger_index: triggerIndex,
          reversal_prob: Number.isFinite(Number(market.reversal_prob)) ? market.reversal_prob : null,
        }).select().single();

        if (tradeInsertError || !tradeData?.id) {
          await haltSessionForSafety(
            supabase,
            botSessionId,
            userId,
            runtimeMode,
            `Failed to record BUY trade for ${market.asset} ${market.direction}: ${tradeInsertError?.message || 'Unknown insert error'}`,
          );
          continue;
        }

        if (isDryRun) {
          const modeledBuyFee = calculateFeeAmount(invested).feeAmount;
          const nextAvailableBalance = Math.max(
            0,
            (dryRunAvailableBeforeBuy ?? getCurrentSimulationAvailableBalance(config, runtimeMode)) - invested - modeledBuyFee,
          );
          initialBalanceInfo = await syncSimulationAvailableBalance(
            supabase,
            userId,
            config,
            runtimeMode,
            nextAvailableBalance,
          );
        }

        const buyFee = await chargeFee(
          supabase,
          userId,
          'buy',
          invested,
          isDryRun,
          runtimeMode,
          tradeData.id,
          insertedPosition.id,
        );
        if ((buyFee.status === 'transferred' || buyFee.status === 'simulated') && buyFee.feeAmount > 0) {
          await updateTradeFeePaid(supabase, tradeData.id, buyFee.feeAmount);
        }
        if ((buyFee.status === 'transferred' || buyFee.status === 'simulated') && buyFee.feeAmount > 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(
              runtimeMode,
              buyFee.status === 'simulated'
                ? `FEE MODELED: $${buyFee.feeAmount.toFixed(4)} (0.1%) on BUY [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]`
                : `FEE COLLECTED: $${buyFee.feeAmount.toFixed(4)} (0.1%) on BUY${buyFee.txHash ? ` | TX: ${buyFee.txHash}` : ''}`,
            )
          });
        } else if (buyFee.status === 'failed' && buyFee.feeAmount > 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'error',
            message: buildRuntimeTaggedMessage(runtimeMode, `FEE TRANSFER FAILED on BUY: $${buyFee.feeAmount.toFixed(4)} | ${buyFee.error || 'Unknown fee transfer error'}`)
          });
        }

        const feeOkay = await enforceLiveFeeSuccess(
          supabase,
          botSessionId,
          userId,
          runtimeMode,
          `${market.asset} ${market.direction} BUY`,
          buyFee,
        );

        const matchedResult = allResults.find(r => r.passed);
        const matchedChecks = matchedResult ? matchedResult.checks.map(c => `${c.field}: ${c.detail}`).join(', ') : '';

        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: 'success',
          message: buildRuntimeTaggedMessage(runtimeMode, `BUY ${market.asset} ${market.direction} @ ${priceToUse.toFixed(1)}c | ${tradeSize} contracts | $${invested.toFixed(2)} | Trigger #${triggerIndex + 1}${!feeOkay ? ' | Fee collection failed - runtime halted' : ''}${isDryRun ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        if (matchedChecks) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `BUY criteria met: ${matchedChecks}`)
          });
        }

        await supabase
          .from('live_market_data')
          .update({ buy_signal: true })
          .eq('bot_session_id', botSessionId)
          .eq('market_id', market.market_id);

        await sendDiscordWebhook(supabase, userId, {
          author: { name: `${market.asset} ${market.direction === 'UP' ? 'Up' : 'Down'} - ${market.market_type}` },
          description: `${isDryRun ? `[${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}] ` : ''}Bought **${market.direction}** shares`,
          color: market.direction === 'UP' ? 0x00FF00 : 0xFF0000,
          fields: [
            { name: 'Asset', value: market.asset, inline: true },
            { name: 'Direction', value: market.direction, inline: true },
            { name: 'Entry Price', value: `${priceToUse.toFixed(1)}c`, inline: true },
            { name: 'Contracts', value: `${tradeSize}`, inline: true },
            { name: 'Invested', value: `$${invested.toFixed(2)}`, inline: true },
            { name: 'Reversal P', value: `${(market.reversal_prob * 100).toFixed(1)}%`, inline: true },
            { name: 'Time Left', value: `${Math.floor(market.time_left / 60)}m ${market.time_left % 60}s`, inline: true },
          ],
          footer: { text: `${WEBHOOK_FOOTER} | Trigger #${triggerIndex + 1}` },
          timestamp: new Date().toISOString(),
        }, runtimeMode);

        positionKeys.add(marketKey);
        if (!feeOkay) {
          return;
        }
      }
    }

    if (shouldLogAnalysis && analysisLogs.length > 0) {
      lastAnalysisLogTime = now;
      const batchedLogs = analysisLogs.map(msg => ({
        user_id: userId,
        runtime_mode: runtimeMode,
        log_type: 'info',
        message: buildRuntimeTaggedMessage(runtimeMode, msg)
      }));

      for (const log of batchedLogs) {
        await supabase.from('bot_logs').insert(log);
      }
    }

    const { data: activePositions } = await supabase
      .from('positions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .eq('runtime_mode', runtimeMode);

    const { data: allMarketsForPositions } = await supabase
      .from('live_market_data')
      .select('*')
      .eq('user_id', userId);

    for (const position of activePositions || []) {
      const market = activeLiveMarkets.find(m =>
        m.asset.toUpperCase() === position.asset.toUpperCase() &&
        normalizeMarketType(m.market_type) === normalizeMarketType(position.market_type) &&
        m.market_id === position.market_id
      );

      const anyMarket = (allMarketsForPositions || []).find((m: any) =>
        m.asset.toUpperCase() === position.asset.toUpperCase() &&
        normalizeMarketType(m.market_type) === normalizeMarketType(position.market_type) &&
        m.market_id === position.market_id
      );

      const effectiveMarket = (market || anyMarket || null) as LiveMarket | null;
      const positionMarketExpired = isPositionMarketExpired(position, effectiveMarket);

      if (positionMarketExpired) {
        const endTimeMs = getPositionMarketExpiryMs(position, effectiveMarket) ?? Date.now();
        const historicalPrice = await fetchPriceAtTimestamp(position.asset, endTimeMs);
        const liveCryptoPrice = historicalPrice || await fetchLiveCryptoPrice(position.asset);
        const finalPrice = position.final_crypto_price || liveCryptoPrice || position.opening_price;
        const targetPrice = position.target_price || effectiveMarket?.target_price || position.opening_price || effectiveMarket?.opening_price || 0;

        if (!targetPrice || targetPrice === 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            log_type: 'warning',
            message: `Cannot settle ${position.asset} ${position.direction}: No target price available`
          });
          continue;
        }

        if (!position.final_crypto_price && liveCryptoPrice) {
          await supabase
            .from('positions')
            .update({ final_crypto_price: liveCryptoPrice })
            .eq('id', position.id);
        }

        const won = (position.direction === 'UP' && finalPrice >= targetPrice) ||
                   (position.direction === 'DOWN' && finalPrice < targetPrice);
        const settlementPrice = won ? 100 : 0;
        const entryValue = (position.entry_price / 100) * position.quantity;
        const exitValue = (settlementPrice / 100) * position.quantity;
        const grossProfitLoss = exitValue - entryValue;
        const orderId = `${getRuntimeOrderPrefix(runtimeMode)}_settle_${Date.now()}`;

        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: won ? 'success' : 'warning',
          message: buildRuntimeTaggedMessage(runtimeMode, `MARKET EXPIRED - SETTLING ${position.asset} ${position.direction}: Final=$${finalPrice.toFixed(2)}, Target=$${targetPrice.toFixed(2)}, Result=${won ? 'WON +$' + position.quantity.toFixed(2) : 'LOST -$' + entryValue.toFixed(2)}${resolvedMode.isSimulation ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        const { data: settleUpdate, error: settleUpdateErr } = await supabase
          .from('positions')
          .update({
            is_active: false,
            exit_price: settlementPrice,
            profit_loss: grossProfitLoss,
            closed_at: new Date().toISOString(),
            settled: true,
            won: won,
            current_price: settlementPrice,
            final_crypto_price: finalPrice,
            exit_asset_price: finalPrice,
            exit_reversal_prob: Number.isFinite(Number(effectiveMarket?.reversal_prob)) ? effectiveMarket?.reversal_prob : null,
          })
          .eq('id', position.id)
          .eq('is_active', true)
          .select('id');

        if (settleUpdateErr || !settleUpdate || settleUpdate.length === 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `Skipping settle for ${position.asset} ${position.direction}: already closed by another worker`)
          });
          continue;
        }

        const { data: settleTradeData, error: settleTradeError } = await supabase.from('trades').insert({
          user_id: userId,
          market_id: position.market_id,
          position_id: position.id,
          asset: position.asset,
          market_type: position.market_type,
          direction: position.direction,
          side: 'SETTLE',
          price: settlementPrice,
          quantity: position.quantity,
          profit_loss: grossProfitLoss,
          status: 'SETTLED',
          is_dry_run: position.is_dry_run,
          runtime_mode: runtimeMode,
          order_id: orderId,
        }).select().single();

        if (settleTradeError || !settleTradeData?.id) {
          await haltSessionForSafety(
            supabase,
            botSessionId,
            userId,
            runtimeMode,
            `Failed to record settlement trade for ${position.asset} ${position.direction}: ${settleTradeError?.message || 'Unknown insert error'}`,
          );
          return;
        }

        if (position.is_dry_run) {
          const nextAvailableBalance = getCurrentSimulationAvailableBalance(config, runtimeMode) + exitValue;
          const balanceInfo = await syncSimulationAvailableBalance(
            supabase,
            userId,
            config,
            runtimeMode,
            nextAvailableBalance,
          );

          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: won ? 'success' : 'warning',
            message: buildRuntimeTaggedMessage(runtimeMode, `${resolvedMode.isShadow ? 'SHADOW' : 'DRY'} BALANCE: ${won ? 'WON' : 'LOST'} -> Total: $${balanceInfo.total.toFixed(2)}, Available: $${balanceInfo.available.toFixed(2)}`)
          });
        }

        if (won && !position.is_dry_run) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, 'Resolved winnings are ready for manual or scheduled auto-claim processing.')
          });
        }

        const { netProfitLoss } = await syncClosedPositionProfitLoss(
          supabase,
          userId,
          position.id,
          settleTradeData.id,
          grossProfitLoss,
        );
        const profitLoss = netProfitLoss;
        const plPrefix = profitLoss >= 0 ? '+' : '';
        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: won ? 'success' : 'error',
          message: buildRuntimeTaggedMessage(runtimeMode, `SETTLED ${position.asset} ${position.direction} | ${won ? 'WON' : 'LOST'} | P/L: ${plPrefix}$${profitLoss.toFixed(2)}${resolvedMode.isSimulation ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        await sendDiscordWebhook(supabase, userId, {
          author: { name: `${position.asset} ${position.direction} - SETTLED` },
          description: `${resolvedMode.isSimulation ? `[${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}] ` : ''}Market expired - **${won ? 'WON' : 'LOST'}**`,
          color: won ? 0x00FF00 : 0xFF0000,
          fields: [
            { name: 'Asset', value: position.asset, inline: true },
            { name: 'Direction', value: position.direction, inline: true },
            { name: 'Result', value: won ? 'WON' : 'LOST', inline: true },
            { name: 'Entry Price', value: `${position.entry_price.toFixed(1)}c`, inline: true },
            { name: 'Settlement', value: `${settlementPrice}c`, inline: true },
            { name: 'P/L', value: `**${plPrefix}$${profitLoss.toFixed(2)}**`, inline: true },
            { name: 'Final Crypto', value: `$${finalPrice.toFixed(2)}`, inline: true },
            { name: 'Target', value: `$${targetPrice.toFixed(2)}`, inline: true },
          ],
          footer: { text: WEBHOOK_FOOTER },
          timestamp: new Date().toISOString(),
        }, runtimeMode);

        continue;
      }

      if (!market && !anyMarket) {
        const liveCryptoPrice = await fetchLiveCryptoPrice(position.asset);
        if (liveCryptoPrice && position.target_price) {
          const stillWinning = (position.direction === 'UP' && liveCryptoPrice > position.target_price) ||
                               (position.direction === 'DOWN' && liveCryptoPrice < position.target_price);
          await supabase.from('bot_logs').insert({
            user_id: userId,
            log_type: 'info',
            message: `${position.asset} ${position.direction}: No matching market data (new market started). Position still ${stillWinning ? 'winning' : 'losing'}. Awaiting settlement.`
          });
        }
        continue;
      }

      if (isMarketRecordExpired(effectiveMarket)) {
        const endTimeMs = getPositionMarketExpiryMs(position, effectiveMarket) ?? Date.now();
        const historicalPrice = await fetchPriceAtTimestamp(position.asset, endTimeMs);
        const liveCryptoPrice = historicalPrice || await fetchLiveCryptoPrice(position.asset);
        const cryptoPrice = liveCryptoPrice ?? effectiveMarket.crypto_price;
        const targetPrice = (position as any).target_price || effectiveMarket.target_price || effectiveMarket.opening_price || position.opening_price || 0;

        if (!targetPrice || targetPrice === 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            log_type: 'warning',
            message: `Cannot settle ${position.asset} ${position.direction}: No target price available`
          });
          continue;
        }

        const won = (position.direction === 'UP' && cryptoPrice >= targetPrice) ||
                   (position.direction === 'DOWN' && cryptoPrice < targetPrice);
        const finalPrice = won ? 100 : 0;
        const entryValue = (position.entry_price / 100) * position.quantity;
        const exitValue = (finalPrice / 100) * position.quantity;
        const grossProfitLoss = exitValue - entryValue;
        const orderId = `${getRuntimeOrderPrefix(runtimeMode)}_settle_${Date.now()}`;

        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: won ? 'success' : 'warning',
          message: buildRuntimeTaggedMessage(runtimeMode, `SETTLED ${position.asset} ${position.direction}: Final=$${cryptoPrice.toFixed(2)}, Target=$${targetPrice.toFixed(2)}, Result=${won ? 'WON +$' + position.quantity.toFixed(2) : 'LOST -$' + entryValue.toFixed(2)}${resolvedMode.isSimulation ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        const { data: settleUpdate2, error: settleUpdate2Err } = await supabase
          .from('positions')
          .update({
            is_active: false,
            exit_price: finalPrice,
            profit_loss: grossProfitLoss,
            closed_at: new Date().toISOString(),
            settled: true,
            won: won,
            current_price: finalPrice,
            final_crypto_price: cryptoPrice,
            exit_asset_price: cryptoPrice,
            exit_reversal_prob: Number.isFinite(Number(effectiveMarket?.reversal_prob)) ? effectiveMarket?.reversal_prob : null,
          })
          .eq('id', position.id)
          .eq('is_active', true)
          .select('id');

        if (settleUpdate2Err || !settleUpdate2 || settleUpdate2.length === 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `Skipping settle for ${position.asset} ${position.direction}: already closed by another worker`)
          });
          continue;
        }

        const { data: settleTradeData2, error: settleTradeError2 } = await supabase.from('trades').insert({
          user_id: userId,
          market_id: effectiveMarket.market_id,
          position_id: position.id,
          asset: position.asset,
          market_type: position.market_type,
          direction: position.direction,
          side: 'SETTLE',
          price: finalPrice,
          quantity: position.quantity,
          profit_loss: grossProfitLoss,
          status: 'SETTLED',
          is_dry_run: position.is_dry_run,
          runtime_mode: runtimeMode,
          order_id: orderId,
        }).select().single();

        if (settleTradeError2 || !settleTradeData2?.id) {
          await haltSessionForSafety(
            supabase,
            botSessionId,
            userId,
            runtimeMode,
            `Failed to record settlement trade for ${position.asset} ${position.direction}: ${settleTradeError2?.message || 'Unknown insert error'}`,
          );
          return;
        }

        if (position.is_dry_run) {
          const nextAvailableBalance = getCurrentSimulationAvailableBalance(config, runtimeMode) + exitValue;
          const balanceInfo = await syncSimulationAvailableBalance(
            supabase,
            userId,
            config,
            runtimeMode,
            nextAvailableBalance,
          );

          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: won ? 'success' : 'warning',
            message: buildRuntimeTaggedMessage(runtimeMode, `${resolvedMode.isShadow ? 'SHADOW' : 'DRY'} BALANCE: ${won ? 'WON' : 'LOST'} -> Total: $${balanceInfo.total.toFixed(2)}, Available: $${balanceInfo.available.toFixed(2)}`)
          });
        }

        if (won && !position.is_dry_run) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, 'Resolved winnings are ready for manual or scheduled auto-claim processing.')
          });
        }

        const { netProfitLoss } = await syncClosedPositionProfitLoss(
          supabase,
          userId,
          position.id,
          settleTradeData2.id,
          grossProfitLoss,
        );
        const profitLoss = netProfitLoss;
        const plPrefix = profitLoss >= 0 ? '+' : '';
        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: won ? 'success' : 'error',
          message: buildRuntimeTaggedMessage(runtimeMode, `SETTLED ${position.asset} ${position.direction} | ${won ? 'WON' : 'LOST'} | P/L: ${plPrefix}$${profitLoss.toFixed(2)}${resolvedMode.isSimulation ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        await sendDiscordWebhook(supabase, userId, {
          author: { name: `${position.asset} ${position.direction} - SETTLED` },
          description: `${resolvedMode.isSimulation ? `[${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}] ` : ''}Market settled - **${won ? 'WON' : 'LOST'}**`,
          color: won ? 0x00FF00 : 0xFF0000,
          fields: [
            { name: 'Asset', value: position.asset, inline: true },
            { name: 'Direction', value: position.direction, inline: true },
            { name: 'Result', value: won ? 'WON' : 'LOST', inline: true },
            { name: 'Entry Price', value: `${position.entry_price.toFixed(1)}c`, inline: true },
            { name: 'Settlement', value: `${finalPrice}c`, inline: true },
            { name: 'P/L', value: `**${plPrefix}$${profitLoss.toFixed(2)}**`, inline: true },
          ],
          footer: { text: WEBHOOK_FOOTER },
          timestamp: new Date().toISOString(),
        }, runtimeMode);

        continue;
      }

      let currentPrice = position.direction === 'UP' ? effectiveMarket.up_price : effectiveMarket.down_price;

      await supabase
        .from('positions')
        .update({ current_price: currentPrice })
        .eq('id', position.id);

      if (!market || market.time_left <= 5) continue;

      const { shouldSell, triggerIndex, reason, allResults: sellResults } = evaluateSellTriggers(sellTriggers, market, position);

      if (shouldLogAnalysis && sellResults.length > 0) {
        const sellAnalysis = formatTriggerAnalysis('SELL', market, sellResults.map(r => ({ ...r, reason: r.reason })));
        if (sellAnalysis) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            log_type: 'info',
            message: sellAnalysis
          });
        }
      }

      if (shouldSell) {
        const entryValue = (position.entry_price / 100) * position.quantity;
        let exitValue = (currentPrice / 100) * position.quantity;
        let grossProfitLoss = exitValue - entryValue;
        let profitLoss = grossProfitLoss;
        let profitPct = entryValue > 0 ? (profitLoss / entryValue) * 100 : 0;
        let orderId = `${getRuntimeOrderPrefix(runtimeMode)}_sell_${Date.now()}`;

        if (!resolvedMode.isSimulation) {
          const tokenId = getTokenIdForDirection((market as any).raw_data, position.direction);

          if (!tokenId) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'error',
              message: buildRuntimeTaggedMessage(runtimeMode, `No token ID found for ${position.asset} ${position.direction} - cannot execute live sell`)
            });
            continue;
          }

          const liveOrderResult = await executeLiveOrder(
            supabase,
            userId,
            market,
            tokenId,
            position.direction,
            'SELL',
            position.quantity
          );

          if (!liveOrderResult.success) {
            await supabase.from('bot_logs').insert({
              user_id: userId,
              runtime_mode: runtimeMode,
              log_type: 'error',
              message: buildRuntimeTaggedMessage(runtimeMode, `LIVE SELL FAILED for ${position.asset} ${position.direction}: ${liveOrderResult.error}`)
            });
            continue;
          }

          currentPrice = liveOrderResult.executedPriceCents || currentPrice;
          exitValue = (currentPrice / 100) * position.quantity;
          grossProfitLoss = exitValue - entryValue;
          profitLoss = grossProfitLoss;
          profitPct = entryValue > 0 ? (profitLoss / entryValue) * 100 : 0;
          orderId = liveOrderResult.orderId || orderId;
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'success',
            message: buildRuntimeTaggedMessage(runtimeMode, `LIVE SELL MATCHED: ${position.asset} ${position.direction} @ ${currentPrice.toFixed(2)}c | ${position.quantity.toFixed(4)} shares | Order ID: ${orderId}${liveOrderResult.txHash ? ` | TX: ${liveOrderResult.txHash}` : ''}`)
          });
        } else if (resolvedMode.isShadow) {
          await incrementSessionMetric(supabase, botSessionId, 'shadow_skip_count');
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `Shadow skipped live SELL execution for ${position.asset} ${position.direction}. Would exit ${position.quantity.toFixed(4)} shares at ${currentPrice.toFixed(2)}c. Reason: shadow mode blocks live side effects.`),
          });
        }

        const provisionalWonOnSell = profitLoss > 0;

        const { data: sellUpdate, error: sellUpdateErr } = await supabase
          .from('positions')
          .update({
            is_active: false,
            exit_price: currentPrice,
            profit_loss: profitLoss,
            closed_at: new Date().toISOString(),
            won: provisionalWonOnSell,
            exit_asset_price: market.crypto_price ?? null,
            exit_reversal_prob: Number.isFinite(Number(market.reversal_prob)) ? market.reversal_prob : null,
          })
          .eq('id', position.id)
          .eq('is_active', true)
          .select('id');

        if (sellUpdateErr || !sellUpdate || sellUpdate.length === 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(runtimeMode, `Skipping sell for ${position.asset} ${position.direction}: already closed by another worker`)
          });
          continue;
        }

        const { data: sellTradeData, error: sellTradeError } = await supabase.from('trades').insert({
          user_id: userId,
          market_id: market.market_id,
          position_id: position.id,
          asset: market.asset,
          market_type: market.market_type,
          direction: position.direction,
          side: 'SELL',
          price: currentPrice,
          quantity: position.quantity,
          profit_loss: profitLoss,
          status: 'FILLED',
          is_dry_run: position.is_dry_run,
          runtime_mode: runtimeMode,
          order_id: orderId,
          trigger_index: triggerIndex,
          reversal_prob: Number.isFinite(Number(market.reversal_prob)) ? market.reversal_prob : null,
        }).select().single();

        if (sellTradeError || !sellTradeData?.id) {
          await haltSessionForSafety(
            supabase,
            botSessionId,
            userId,
            runtimeMode,
            `Failed to record SELL trade for ${position.asset} ${position.direction}: ${sellTradeError?.message || 'Unknown insert error'}`,
          );
          return;
        }

        if (position.is_dry_run) {
          const modeledSellFee = calculateFeeAmount(exitValue).feeAmount;
          const nextAvailableBalance = getCurrentSimulationAvailableBalance(config, runtimeMode) + exitValue - modeledSellFee;
          initialBalanceInfo = await syncSimulationAvailableBalance(
            supabase,
            userId,
            config,
            runtimeMode,
            nextAvailableBalance,
          );
        }

        const sellFee = await chargeFee(
          supabase,
          userId,
          'sell',
          exitValue,
          position.is_dry_run,
          runtimeMode,
          sellTradeData.id,
          position.id,
        );
        if ((sellFee.status === 'transferred' || sellFee.status === 'simulated') && sellFee.feeAmount > 0) {
          await updateTradeFeePaid(supabase, sellTradeData.id, sellFee.feeAmount);
        }
        if ((sellFee.status === 'transferred' || sellFee.status === 'simulated') && sellFee.feeAmount > 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'info',
            message: buildRuntimeTaggedMessage(
              runtimeMode,
              sellFee.status === 'simulated'
                ? `FEE MODELED: $${sellFee.feeAmount.toFixed(4)} (0.1%) on SELL [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]`
                : `FEE COLLECTED: $${sellFee.feeAmount.toFixed(4)} (0.1%) on SELL${sellFee.txHash ? ` | TX: ${sellFee.txHash}` : ''}`,
            )
          });
        } else if (sellFee.status === 'failed' && sellFee.feeAmount > 0) {
          await supabase.from('bot_logs').insert({
            user_id: userId,
            runtime_mode: runtimeMode,
            log_type: 'error',
            message: buildRuntimeTaggedMessage(runtimeMode, `FEE TRANSFER FAILED on SELL: $${sellFee.feeAmount.toFixed(4)} | ${sellFee.error || 'Unknown fee transfer error'}`)
          });
        }

        const { netProfitLoss } = await syncClosedPositionProfitLoss(
          supabase,
          userId,
          position.id,
          sellTradeData.id,
          grossProfitLoss,
        );
        profitLoss = netProfitLoss;
        profitPct = entryValue > 0 ? (profitLoss / entryValue) * 100 : 0;
        const wonOnSell = profitLoss > 0;
        await supabase
          .from('positions')
          .update({ won: wonOnSell })
          .eq('id', position.id);

        const feeOkay = await enforceLiveFeeSuccess(
          supabase,
          botSessionId,
          userId,
          runtimeMode,
          `${position.asset} ${position.direction} SELL`,
          sellFee,
        );

        const plPrefix = profitLoss >= 0 ? '+' : '';
        await supabase.from('bot_logs').insert({
          user_id: userId,
          runtime_mode: runtimeMode,
          log_type: profitLoss >= 0 ? 'success' : 'warning',
          message: buildRuntimeTaggedMessage(runtimeMode, `SELL ${position.asset} ${position.direction} @ ${currentPrice.toFixed(1)}c | P/L: ${plPrefix}$${profitLoss.toFixed(2)} (${plPrefix}${profitPct.toFixed(1)}%) | ${reason}${!feeOkay ? ' | Fee collection failed - runtime halted' : ''}${resolvedMode.isSimulation ? ` [${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}]` : ''}`)
        });

        await supabase
          .from('live_market_data')
          .update({ sell_signal: true })
          .eq('bot_session_id', botSessionId)
          .eq('market_id', market.market_id);

        await sendDiscordWebhook(supabase, userId, {
          author: { name: `${position.asset} ${position.direction === 'UP' ? 'Up' : 'Down'} - ${position.market_type}` },
          description: `${resolvedMode.isSimulation ? `[${resolvedMode.isShadow ? 'SHADOW' : 'PAPER'}] ` : ''}Sold **${position.direction}** position`,
          color: profitLoss >= 0 ? 0x00FF00 : 0xFF0000,
          fields: [
            { name: 'Asset', value: position.asset, inline: true },
            { name: 'Direction', value: position.direction, inline: true },
            { name: 'Exit Price', value: `${currentPrice.toFixed(1)}c`, inline: true },
            { name: 'Entry Price', value: `${position.entry_price.toFixed(1)}c`, inline: true },
            { name: 'Contracts', value: `${position.quantity}`, inline: true },
            { name: 'P/L', value: `**${plPrefix}$${profitLoss.toFixed(2)}** (${plPrefix}${profitPct.toFixed(1)}%)`, inline: true },
            { name: 'Reason', value: reason, inline: false },
          ],
          footer: { text: `${WEBHOOK_FOOTER} | Trigger #${triggerIndex + 1}` },
          timestamp: new Date().toISOString(),
        }, runtimeMode);

        if (!feeOkay) {
          return;
        }
      }
    }

  } catch (error: any) {
    console.error('Trading cycle error:', error);
    await supabase.from('bot_logs').insert({
      user_id: userId,
      log_type: 'error',
      message: `Trading error: ${error.message}`
    });
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    let requestBody: Record<string, unknown> = {};
    try {
      requestBody = await req.json();
    } catch {
      requestBody = {};
    }
    const requestUrl = new URL(req.url);

    const action = String(requestBody.action || "process").toLowerCase();

    if (action === "claim") {
      const auth = await requireAuthenticatedUser(req, corsHeaders);
      if (auth.errorResponse) {
        return auth.errorResponse;
      }

      const requestedUserId = String(requestBody.user_id || requestBody.userId || auth.user.id);
      if (requestedUserId !== auth.user.id) {
        return jsonResponse({ error: "Forbidden" }, corsHeaders, 403);
      }

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const supabase = createClient(supabaseUrl, supabaseKey);

      const claimResult = await claimEligibleWinnings(supabase, auth.user.id, {
        claimType: "MANUAL",
        minAmount: 0,
        conditionId: String(requestBody.condition_id || requestBody.conditionId || ""),
      });

      return jsonResponse({
        success: claimResult.success,
        claimed_amount: claimResult.claimedAmount,
        fee_amount: claimResult.feeAmount,
        processed: claimResult.processed,
        results: claimResult.results,
      }, corsHeaders);
    }

    if (action === "process-user") {
      const auth = await requireAuthenticatedUser(req, corsHeaders);
      if (auth.errorResponse) {
        return auth.errorResponse;
      }

      const requestedUserId = String(requestBody.user_id || requestBody.userId || auth.user.id);
      if (requestedUserId !== auth.user.id) {
        return jsonResponse({ error: "Forbidden" }, corsHeaders, 403);
      }

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const supabase = createClient(supabaseUrl, supabaseKey);

      const { data: fetchedSessions } = await supabase
        .from('bot_sessions')
        .select('id, user_id, runtime_mode, config_snapshot, enabled_assets, enabled_market_types')
        .eq('is_active', true)
        .eq('user_id', auth.user.id);

      const activeSessions = await filterAuthorizedRuntimeSessions(
        supabase,
        (fetchedSessions || []) as any,
      );

      if (!activeSessions?.length) {
        return jsonResponse({ success: true, processed: 0, message: 'No active bot sessions for this user' }, corsHeaders);
      }

      try {
        await refreshLiveMarketDataForSessions(supabase, activeSessions as any);
      } catch (refreshError: any) {
        console.warn("[trading-worker] User-scoped live market refresh failed:", refreshError?.message || refreshError);
        await supabase.from("bot_logs").insert({
          user_id: auth.user.id,
          runtime_mode: (activeSessions?.[0]?.runtime_mode as RuntimeMode) || 'dry_run',
          log_type: "warning",
          message: buildRuntimeTaggedMessage(
            (activeSessions?.[0]?.runtime_mode as RuntimeMode) || 'dry_run',
            `Live market refresh failed before processing: ${refreshError?.message || refreshError}`,
          ),
        });
      }

      let processed = 0;
      for (const session of activeSessions) {
        const config = await loadConfigForActiveSession(supabase, session);
        await processTradingCycle(supabase, session.user_id, config, session.id);
        await checkAndSendHourlyReport(supabase, session.user_id, config, session.id);
        processed++;
      }

      return jsonResponse({
        success: true,
        processed,
        message: `Processed ${processed} user-scoped bot session${processed === 1 ? '' : 's'}`,
      }, corsHeaders);
    }

    const schedulerAuth = await requireInternalScheduler(
      req,
      corsHeaders,
      String(requestBody.scheduler_token || requestUrl.searchParams.get("scheduler_token") || ""),
    );
    if (schedulerAuth.errorResponse) {
      return schedulerAuth.errorResponse;
    }

    console.log("[trading-worker] Triggered by internal scheduler");

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: fetchedSessions } = await supabase
      .from('bot_sessions')
      .select('id, user_id, runtime_mode, config_snapshot, enabled_assets, enabled_market_types')
      .eq('is_active', true);

    const activeSessions = await filterAuthorizedRuntimeSessions(
      supabase,
      (fetchedSessions || []) as any,
    );

    try {
      if (activeSessions?.length) {
        await refreshLiveMarketDataForSessions(supabase, activeSessions as any);
      }
    } catch (refreshError: any) {
      console.warn("[trading-worker] Scheduled live market refresh failed:", refreshError?.message || refreshError);
      if (activeSessions?.length) {
        await supabase.from("bot_logs").insert(
          activeSessions.map((session) => ({
            user_id: session.user_id,
            runtime_mode: (session.runtime_mode as RuntimeMode) || 'dry_run',
            log_type: "warning",
            message: buildRuntimeTaggedMessage(
              (session.runtime_mode as RuntimeMode) || 'dry_run',
              `Scheduled live market refresh failed: ${refreshError?.message || refreshError}`,
            ),
          })),
        );
      }
    }

    const autoClaimsProcessed = await checkAndProcessAutoClaims(supabase);

    if (!activeSessions || activeSessions.length === 0) {
      return new Response(
        JSON.stringify({ message: 'No active bots', processed: 0, auto_claims_processed: autoClaimsProcessed }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let processed = 0;

    for (const session of activeSessions) {
      const config = await loadConfigForActiveSession(supabase, session);
      await processTradingCycle(supabase, session.user_id, config, session.id);
      await checkAndSendHourlyReport(supabase, session.user_id, config, session.id);
      processed++;
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed,
        auto_claims_processed: autoClaimsProcessed,
        message: `Processed ${processed} active bots`,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("Worker error:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
