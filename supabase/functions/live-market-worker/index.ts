import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, requireAuthenticatedUser, requireInternalScheduler } from "../_shared/auth.ts";
import { canAccessProtectedRuntimeModes, getProtectedRuntimeAccessMessage, isProtectedRuntimeMode } from "../_shared/runtimeModeAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, apikey, authorization, X-Bot-Scheduler-Token",
};

interface BotSession {
  id: string;
  user_id: string;
  runtime_mode?: string | null;
  enabled_assets: string[];
  enabled_market_types: string[];
  config_snapshot: any;
}

interface MarketData {
  market_id: string;
  asset: string;
  market_type: string;
  direction: string;
  question: string;
  up_price: number;
  down_price: number;
  crypto_price: number;
  opening_price: number;
  target_price: number;
  percent_diff: number;
  time_left: number;
  is_active: boolean;
  buy_signal: boolean;
  sell_signal: boolean;
  reversal_prob: number;
  ai_reversal_prob: number | null;
  ai_analysis_summary: string | null;
  volume: number;
  quartile: number;
  raw_data: any;
}

interface TechnicalIndicators {
  rsi: number;
  macd: number;
  macd_signal: number;
  macd_histogram: number;
  ema_9: number;
  ema_21: number;
  sma_50: number;
  atr: number;
  momentum: number;
  volatility: number;
}

interface PriceCache {
  [key: string]: {
    price: number;
    timestamp: number;
  };
}

interface IndicatorCache {
  [key: string]: {
    indicators: TechnicalIndicators;
    timestamp: number;
  };
}

interface AIAnalysisCache {
  [key: string]: {
    analysis: any;
    timestamp: number;
  };
}

interface ClobQuote {
  midpoint: number | null;
  bestBid: number | null;
  bestAsk: number | null;
}

interface ClobQuoteCache {
  [key: string]: {
    quote: ClobQuote;
    timestamp: number;
  };
}

interface ResolvedSessionMarketTargets {
  assets: string[];
  marketTypes: string[];
}

interface ResolvedSessionRuntimeConfig {
  assets: string[];
  marketTypes: string[];
  executionConfig: any;
}

interface OrderBookLevel {
  price: string;
  size: string;
}

interface OrderBookResponse {
  bids?: OrderBookLevel[];
  asks?: OrderBookLevel[];
}

const priceCache: PriceCache = {};
const openingPriceCache: PriceCache = {};
const indicatorCache: IndicatorCache = {};
const aiAnalysisCache: AIAnalysisCache = {};
const clobQuoteCache: ClobQuoteCache = {};
const PRICE_CACHE_TTL = 1000;
const OPENING_PRICE_CACHE_TTL = 60000;
const INDICATOR_CACHE_TTL = 5000;
const AI_ANALYSIS_CACHE_TTL = 300000;
const DEFAULT_GAMMA_API = "https://gamma-api.polymarket.com";
const DEFAULT_CLOB_API = "https://clob.polymarket.com";
const SESSION_REFRESH_CONCURRENCY = 4;

async function filterAuthorizedRuntimeSessions(
  supabase: any,
  sessions: BotSession[],
): Promise<BotSession[]> {
  const protectedSessions = sessions.filter((session) =>
    isProtectedRuntimeMode((session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || null) as any)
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
    deniedSessions.map((session) => ({
      user_id: session.user_id,
      runtime_mode: session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || "dry_run",
      log_type: "warning",
      message: `${getProtectedRuntimeAccessMessage()} Existing protected runtime session was deactivated automatically.`,
    })),
  );

  const deniedIds = new Set(deniedSessions.map((session) => session.id));
  return sessions.filter((session) => !deniedIds.has(session.id));
}

function normalizeUrl(value: unknown): string {
  return String(value || "").trim().replace(/\/+$/, "");
}

function buildApiBaseFromProxy(proxyBase: string, apiPath: string): string {
  const normalized = normalizeUrl(proxyBase);
  if (!normalized) return "";
  return `${normalized}${apiPath}`;
}

function getPolymarketProxyUrl(): string {
  const supabaseUrl = normalizeUrl(Deno.env.get("SUPABASE_URL"));
  return supabaseUrl ? `${supabaseUrl}/functions/v1/polymarket-proxy` : "";
}

function shouldUseInternalProxy(apiBase: string, defaultBase: string): boolean {
  const normalized = normalizeUrl(apiBase);
  return !normalized || normalized === defaultBase;
}

async function fetchViaPolymarketProxy(
  endpoint: string,
  params: Record<string, string>,
): Promise<Response> {
  const proxyUrl = getPolymarketProxyUrl();
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";

  if (!proxyUrl || !anonKey) {
    throw new Error("Missing Supabase proxy configuration for Polymarket public API access.");
  }

  const query = new URLSearchParams({
    endpoint,
    ...params,
  });

  return await fetch(`${proxyUrl}?${query.toString()}`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${anonKey}`,
      apikey: anonKey,
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    },
  });
}

async function fetchEventsBySlug(slug: string, gammaApi: string): Promise<any[] | null> {
  const useProxyFirst = shouldUseInternalProxy(gammaApi, DEFAULT_GAMMA_API);
  const attempts: Array<() => Promise<Response>> = [];

  if (useProxyFirst) {
    attempts.push(() => fetchViaPolymarketProxy("events", { slug }));
  }

  attempts.push(() => fetch(`${gammaApi}/events?slug=${encodeURIComponent(slug)}&_t=${Date.now()}`, {
    headers: {
      Accept: "application/json",
      "Cache-Control": "no-cache",
    },
  }));

  if (!useProxyFirst) {
    attempts.push(() => fetchViaPolymarketProxy("events", { slug }));
  }

  for (const attempt of attempts) {
    try {
      const response = await attempt();
      if (!response.ok) {
        console.warn("[live-market-worker] Event fetch returned non-OK status", {
          slug,
          gammaApi,
          status: response.status,
        });
        continue;
      }

      const events = await response.json();
      if (Array.isArray(events)) {
        return events;
      }
    } catch (error: any) {
      console.warn("[live-market-worker] Event fetch attempt failed", {
        slug,
        gammaApi,
        message: error?.message || String(error),
      });
    }
  }

  return null;
}

async function fetchOrderBook(tokenId: string, clobApi: string): Promise<OrderBookResponse | null> {
  const useProxyFirst = shouldUseInternalProxy(clobApi, DEFAULT_CLOB_API);
  const attempts: Array<() => Promise<Response>> = [];

  if (useProxyFirst) {
    attempts.push(() => fetchViaPolymarketProxy("orderbook", { token_id: tokenId }));
  }

  attempts.push(() => fetch(`${clobApi}/book?token_id=${encodeURIComponent(tokenId)}`, {
    headers: { Accept: "application/json" },
  }));

  if (!useProxyFirst) {
    attempts.push(() => fetchViaPolymarketProxy("orderbook", { token_id: tokenId }));
  }

  for (const attempt of attempts) {
    try {
      const response = await attempt();
      if (!response.ok) {
        continue;
      }

      const book = await response.json();
      if (book && typeof book === "object") {
        return book as OrderBookResponse;
      }
    } catch {
      // Try the next strategy.
    }
  }

  return null;
}

export async function refreshLiveMarketDataForSessions(
  supabase: any,
  activeSessions: BotSession[],
): Promise<{ totalMarketsPolled: number }> {
  let totalMarketsPolled = 0;

  for (let index = 0; index < activeSessions.length; index += SESSION_REFRESH_CONCURRENCY) {
    const batch = activeSessions.slice(index, index + SESSION_REFRESH_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((session) => refreshLiveMarketDataForSession(supabase, session)),
    );

    for (const result of results) {
      if (result.status === "fulfilled") {
        totalMarketsPolled += result.value;
      }
    }
  }

  await supabase
    .from("live_market_data")
    .update({ is_active: false })
    .eq("is_active", true)
    .lte("time_left", 0);

  try {
    await supabase.rpc("deactivate_expired_markets");
  } catch {}

  return { totalMarketsPolled };
}

async function refreshLiveMarketDataForSession(
  supabase: any,
  session: BotSession,
): Promise<number> {
  const now = new Date().toISOString();

  try {
    const markets = await pollMarketsForSession(session, supabase);

    if (markets.length === 0) {
      await supabase
        .from("bot_sessions")
        .update({ last_poll_at: now })
        .eq("id", session.id);
      return 0;
    }

    const marketRecords = markets.map((market) => ({
      user_id: session.user_id,
      bot_session_id: session.id,
      ...market,
      polled_at: now,
    }));

    const { error: upsertError } = await supabase
      .from("live_market_data")
      .upsert(marketRecords, {
        onConflict: "bot_session_id,market_id",
      });

    if (upsertError) {
      console.error("Upsert error:", upsertError);
      await supabase
        .from("bot_sessions")
        .update({ last_poll_at: now })
        .eq("id", session.id);
      return 0;
    }

    await syncActivePositionPricesForSession(supabase, session, markets);

    await supabase
      .from("bot_sessions")
      .update({ last_poll_at: now })
      .eq("id", session.id);

    return markets.length;
  } catch (error: any) {
    console.error(`Error polling session ${session.id}:`, error);
    return 0;
  }
}

async function syncActivePositionPricesForSession(
  supabase: any,
  session: BotSession,
  markets: MarketData[],
): Promise<void> {
  try {
    const { data: activePositions, error: positionsError } = await supabase
      .from("positions")
      .select("id, market_id, asset, market_type, direction, current_price")
      .eq("user_id", session.user_id)
      .eq("is_active", true);

    if (positionsError) {
      console.warn("[live-market-worker] Failed to load active positions for price sync", {
        sessionId: session.id,
        userId: session.user_id,
        message: positionsError.message,
      });
      return;
    }

    if (!activePositions?.length) {
      return;
    }

    const marketsById = new Map(
      markets.map((market) => [String(market.market_id), market] as const),
    );
    const marketsByKey = new Map(
      markets.map((market) => [
        `${market.asset.toUpperCase()}:${String(market.market_type).toUpperCase()}`,
        market,
      ] as const),
    );

    const updates = activePositions
      .map((position: any) => {
        const matchedMarket =
          (position.market_id ? marketsById.get(String(position.market_id)) : undefined)
          ?? marketsByKey.get(
            `${String(position.asset || "").toUpperCase()}:${String(position.market_type || "").toUpperCase()}`,
          );

        if (!matchedMarket) {
          return null;
        }

        const nextCurrentPrice = String(position.direction).toUpperCase() === "DOWN"
          ? matchedMarket.down_price
          : matchedMarket.up_price;

        if (Number(position.current_price) === Number(nextCurrentPrice)) {
          return null;
        }

        return {
          id: position.id,
          current_price: nextCurrentPrice,
        };
      })
      .filter(Boolean);

    if (!updates.length) {
      return;
    }

    await Promise.allSettled(
      updates.map((update: any) =>
        supabase
          .from("positions")
          .update({ current_price: update.current_price })
          .eq("id", update.id),
      ),
    );
  } catch (error: any) {
    console.warn("[live-market-worker] Failed to sync active position prices", {
      sessionId: session.id,
      userId: session.user_id,
      message: error?.message || String(error),
    });
  }
}

if (import.meta.main) {
  Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const startTime = Date.now();

  try {
    let requestBody: Record<string, unknown> = {};
    try {
      requestBody = await req.json();
    } catch {
      requestBody = {};
    }
    const requestUrl = new URL(req.url);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceKey) {
      return new Response(
        JSON.stringify({ error: "Missing Supabase credentials" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    let sessionsQuery = supabase
      .from("bot_sessions")
      .select("*")
      .eq("is_active", true);

    const schedulerTokenFromBody = String(requestBody.scheduler_token || "");
    const schedulerTokenFromQuery = String(requestUrl.searchParams.get("scheduler_token") || "");

    if (req.headers.get("X-Bot-Scheduler-Token") || schedulerTokenFromBody || schedulerTokenFromQuery) {
      const schedulerAuth = await requireInternalScheduler(
        req,
        corsHeaders,
        schedulerTokenFromBody || schedulerTokenFromQuery,
      );
      if (schedulerAuth.errorResponse) {
        return schedulerAuth.errorResponse;
      }
      console.log("[live-market-worker] Triggered by internal scheduler");
    } else {
      const auth = await requireAuthenticatedUser(req, corsHeaders);
      if (auth.errorResponse) {
        return auth.errorResponse;
      }

      sessionsQuery = sessionsQuery.eq("user_id", auth.user.id);
      console.log("[live-market-worker] Triggered for single user", { userId: auth.user.id });
    }

    const { data: fetchedSessions, error: sessionsError } = await sessionsQuery;

    if (sessionsError) {
      throw new Error(`Database error: ${sessionsError.message}`);
    }

    const activeSessions = await filterAuthorizedRuntimeSessions(
      supabase,
      (fetchedSessions || []) as BotSession[],
    );

    if (!activeSessions || activeSessions.length === 0) {
      return new Response(
        JSON.stringify({ message: "No active sessions", markets_polled: 0, duration_ms: Date.now() - startTime }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { totalMarketsPolled } = await refreshLiveMarketDataForSessions(
      supabase,
      activeSessions as BotSession[],
    );


    return new Response(
      JSON.stringify({
        message: "Poll complete",
        markets_polled: totalMarketsPolled,
        duration_ms: Date.now() - startTime
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error: any) {
    console.error("Worker error:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  });
}

async function pollMarketsForSession(session: BotSession, supabase: any): Promise<MarketData[]> {
  const markets: MarketData[] = [];

  const runtimeConfig = await resolveSessionRuntimeConfig(session, supabase);
  const resolvedTargets: ResolvedSessionMarketTargets = {
    assets: runtimeConfig.assets,
    marketTypes: runtimeConfig.marketTypes,
  };

  if (!resolvedTargets.assets.length || !resolvedTargets.marketTypes.length) {
    return markets;
  }

  const executionConfig = runtimeConfig.executionConfig || {};
  const clobProxyUrl = normalizeUrl(executionConfig?.clob_proxy_url);
  const publicProxyBase = executionConfig?.polymarket_proxy_url || executionConfig?.public_api_proxy_url || executionConfig?.clob_proxy_url || "";
  const gammaApi = normalizeUrl(executionConfig?.gamma_proxy_url)
    || buildApiBaseFromProxy(String(publicProxyBase || ""), '/gamma-api')
    || 'https://gamma-api.polymarket.com';
  const clobApi = clobProxyUrl || 'https://clob.polymarket.com';

  const uniqueAssets = [...new Set(resolvedTargets.assets)];
  const livePrices: Record<string, number> = {};
  const technicalIndicators: Record<string, TechnicalIndicators> = {};

  await Promise.all(uniqueAssets.map(async (asset) => {
    const [price, indicators] = await Promise.all([
      fetchLivePrice(asset),
      fetchTechnicalIndicators(asset)
    ]);
    if (price) livePrices[asset.toUpperCase()] = price;
    if (indicators) technicalIndicators[asset.toUpperCase()] = indicators;
  }));

  const marketFetchPromises: Promise<MarketData | null>[] = [];

  for (const asset of resolvedTargets.assets) {
    for (const marketType of resolvedTargets.marketTypes) {
      const marketSlug = getMarketSlug(asset, marketType);
      if (!marketSlug) continue;

      const assetUpper = asset.toUpperCase();
      marketFetchPromises.push(
        fetchMarketData(
          marketSlug,
          asset,
          marketType,
          livePrices,
          technicalIndicators[assetUpper],
          supabase,
          gammaApi,
          clobApi
        ).catch(error => {
          console.error(`Error polling ${asset} ${marketType}:`, error);
          return null;
        })
      );
    }
  }

  const marketResults = await Promise.all(marketFetchPromises);
  for (const marketData of marketResults) {
    if (marketData) {
      markets.push(marketData);
    }
  }

  if (markets.length === 0) {
    console.warn("[live-market-worker] Session resolved zero markets", {
      sessionId: session.id,
      userId: session.user_id,
      enabledAssets: resolvedTargets.assets,
      enabledMarketTypes: resolvedTargets.marketTypes,
      gammaApi,
      clobApi,
    });
  } else {
    console.log("[live-market-worker] Session markets resolved", {
      sessionId: session.id,
      userId: session.user_id,
      marketCount: markets.length,
      enabledAssets: resolvedTargets.assets,
      enabledMarketTypes: resolvedTargets.marketTypes,
    });
  }

  return markets;
}

function normalizeConfiguredValues(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return [];
  }

  return values
    .map((value) => String(value || "").trim().toUpperCase())
    .filter(Boolean);
}

function extractConfiguredMarketTargets(configData: any): ResolvedSessionMarketTargets {
  let assets = normalizeConfiguredValues(configData?.trading?.market_types?.enabled_assets);
  let marketTypes = normalizeConfiguredValues(configData?.trading?.market_types?.enabled_types);

  if (assets.length === 0) {
    assets = normalizeConfiguredValues(configData?.analysis?.assets);
  }

  if (assets.length === 0 || marketTypes.length === 0) {
    const buyTriggers = Array.isArray(configData?.trading?.buy_triggers)
      ? configData.trading.buy_triggers
      : [];

    const derivedAssets = new Set<string>();
    const derivedTypes = new Set<string>();

    for (const trigger of buyTriggers) {
      for (const asset of normalizeConfiguredValues(trigger?.assets)) {
        derivedAssets.add(asset);
      }
      for (const marketType of normalizeConfiguredValues(trigger?.market_types)) {
        derivedTypes.add(marketType);
      }
    }

    if (assets.length === 0) {
      assets = Array.from(derivedAssets);
    }
    if (marketTypes.length === 0) {
      marketTypes = Array.from(derivedTypes);
    }
  }

  return { assets, marketTypes };
}

async function resolveSessionRuntimeConfig(
  session: BotSession,
  supabase: any,
): Promise<ResolvedSessionRuntimeConfig> {
  const fallbackTargets: ResolvedSessionRuntimeConfig = {
    assets: normalizeConfiguredValues(session.enabled_assets),
    marketTypes: normalizeConfiguredValues(session.enabled_market_types),
    executionConfig: session.config_snapshot?.execution || {},
  };

  try {
    const { data: configRow } = await supabase
      .from("trading_configs")
      .select("config_data")
      .eq("user_id", session.user_id)
      .maybeSingle();

    const configData = configRow?.config_data || {};
    const configTargets = extractConfiguredMarketTargets(configData);

    return {
      assets: configTargets.assets.length > 0 ? configTargets.assets : fallbackTargets.assets,
      marketTypes: configTargets.marketTypes.length > 0 ? configTargets.marketTypes : fallbackTargets.marketTypes,
      executionConfig: configData?.execution || fallbackTargets.executionConfig,
    };
  } catch (error) {
    console.warn("[live-market-worker] Failed to resolve current runtime config", {
      sessionId: session.id,
      userId: session.user_id,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  return fallbackTargets;
}

async function fetchTechnicalIndicators(asset: string): Promise<TechnicalIndicators | null> {
  const assetUpper = asset.toUpperCase();
  const cacheKey = `indicators_${assetUpper}`;
  const cached = indicatorCache[cacheKey];

  if (cached && Date.now() - cached.timestamp < INDICATOR_CACHE_TTL) {
    return cached.indicators;
  }

  try {
    const symbol = `${assetUpper}USDT`;
    const response = await fetchWithTimeout(
      `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1m&limit=100`,
      3000
    );

    if (!response?.ok) return cached?.indicators || null;

    const klines = await response.json();
    if (!klines || klines.length < 50) return null;

    const closes = klines.map((k: any[]) => parseFloat(k[4]));
    const highs = klines.map((k: any[]) => parseFloat(k[2]));
    const lows = klines.map((k: any[]) => parseFloat(k[3]));

    const rsi = calculateRSI(closes, 14);
    const { macd, signal, histogram } = calculateMACD(closes);
    const ema9 = calculateEMA(closes, 9);
    const ema21 = calculateEMA(closes, 21);
    const sma50 = calculateSMA(closes, 50);
    const atr = calculateATR(highs, lows, closes, 14);

    const recentCloses = closes.slice(-10);
    const momentum = recentCloses.length >= 2
      ? ((recentCloses[recentCloses.length - 1] - recentCloses[0]) / recentCloses[0]) * 100
      : 0;

    const returns = [];
    for (let i = 1; i < closes.length; i++) {
      returns.push((closes[i] - closes[i-1]) / closes[i-1]);
    }
    const volatility = calculateStdDev(returns) * Math.sqrt(60 * 24);

    const indicators: TechnicalIndicators = {
      rsi,
      macd,
      macd_signal: signal,
      macd_histogram: histogram,
      ema_9: ema9,
      ema_21: ema21,
      sma_50: sma50,
      atr,
      momentum,
      volatility
    };

    indicatorCache[cacheKey] = { indicators, timestamp: Date.now() };
    return indicators;
  } catch (error) {
    console.error(`Error fetching indicators for ${asset}:`, error);
    return null;
  }
}

function calculateRSI(closes: number[], period: number = 14): number {
  if (closes.length < period + 1) return 50;

  let gains = 0;
  let losses = 0;

  for (let i = closes.length - period; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }

  const avgGain = gains / period;
  const avgLoss = losses / period;

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

function calculateMACD(closes: number[]): { macd: number; signal: number; histogram: number } {
  const ema12 = calculateEMA(closes, 12);
  const ema26 = calculateEMA(closes, 26);
  const macd = ema12 - ema26;

  const macdValues: number[] = [];
  for (let i = 26; i < closes.length; i++) {
    const ema12Val = calculateEMA(closes.slice(0, i + 1), 12);
    const ema26Val = calculateEMA(closes.slice(0, i + 1), 26);
    macdValues.push(ema12Val - ema26Val);
  }

  const signal = macdValues.length >= 9 ? calculateEMA(macdValues, 9) : macd;
  const histogram = macd - signal;

  return { macd, signal, histogram };
}

function calculateEMA(data: number[], period: number): number {
  if (data.length < period) return data[data.length - 1] || 0;

  const k = 2 / (period + 1);
  let ema = data.slice(0, period).reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < data.length; i++) {
    ema = data[i] * k + ema * (1 - k);
  }

  return ema;
}

function calculateSMA(data: number[], period: number): number {
  if (data.length < period) return data.reduce((a, b) => a + b, 0) / data.length;
  return data.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function calculateATR(highs: number[], lows: number[], closes: number[], period: number): number {
  if (highs.length < period + 1) return 0;

  const trValues: number[] = [];
  for (let i = 1; i < highs.length; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trValues.push(tr);
  }

  return trValues.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function calculateStdDev(data: number[]): number {
  if (data.length < 2) return 0;
  const mean = data.reduce((a, b) => a + b, 0) / data.length;
  const squaredDiffs = data.map(x => Math.pow(x - mean, 2));
  return Math.sqrt(squaredDiffs.reduce((a, b) => a + b, 0) / data.length);
}

async function fetchWithTimeout(url: string, timeoutMs: number = 3000): Promise<Response | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    return response;
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

async function fetchLivePrice(asset: string): Promise<number | null> {
  const assetUpper = asset.toUpperCase();
  const cacheKey = `live_${assetUpper}`;
  const cached = priceCache[cacheKey];
  if (cached && Date.now() - cached.timestamp < PRICE_CACHE_TTL) {
    return cached.price;
  }

  const binanceSymbol = `${assetUpper}USDT`;
  const binanceResponse = await fetchWithTimeout(`https://api.binance.com/api/v3/ticker/price?symbol=${binanceSymbol}`, 2000);

  if (binanceResponse?.ok) {
    try {
      const data = await binanceResponse.json();
      if (data.price && !data.code) {
        const price = parseFloat(data.price);
        priceCache[cacheKey] = { price, timestamp: Date.now() };
        return price;
      }
    } catch {}
  }

  const coinbaseSymbol = `${assetUpper}-USD`;
  const coinbaseResponse = await fetchWithTimeout(`https://api.coinbase.com/v2/prices/${coinbaseSymbol}/spot`, 2000);

  if (coinbaseResponse?.ok) {
    try {
      const data = await coinbaseResponse.json();
      if (data.data?.amount) {
        const price = parseFloat(data.data.amount);
        priceCache[cacheKey] = { price, timestamp: Date.now() };
        return price;
      }
    } catch {}
  }

  if (cached) {
    return cached.price;
  }

  console.error(`No prices fetched for ${asset}`);
  return null;
}

async function fetchChainlinkPrice(asset: string, timestamp: number): Promise<number | null> {
  const assetUpper = asset.toUpperCase();

  const chainlinkFeeds: Record<string, string> = {
    'BTC': '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c',
    'ETH': '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
    'SOL': '0x4ffC43a60e009B551865A93d232E33Fce9f01507',
    'XRP': '0xCed2660c6Dd1Ffd856A5A82C67f3482d88C50b12'
  };

  const feedAddress = chainlinkFeeds[assetUpper];
  if (!feedAddress) return null;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY");

    if (!supabaseUrl || !supabaseKey) return null;

    const response = await fetch(`${supabaseUrl}/functions/v1/chainlink-proxy`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${supabaseKey}`,
        'apikey': supabaseKey
      },
      body: JSON.stringify({
        asset: assetUpper,
        timestamp: Math.floor(timestamp / 1000)
      })
    });

    if (response.ok) {
      const data = await response.json();
      if (data.price) {
        return data.price;
      }
    }
  } catch (e) {
    console.error(`Chainlink proxy error for ${asset}:`, e);
  }

  return null;
}

async function fetchOpeningPrice(asset: string, marketType: string, eventStartTime: number): Promise<number | null> {
  const assetUpper = asset.toUpperCase();
  const cacheKey = `open_${assetUpper}_${marketType}_${eventStartTime}`;
  const cached = openingPriceCache[cacheKey];
  if (cached && Date.now() - cached.timestamp < OPENING_PRICE_CACHE_TTL) {
    return cached.price;
  }

  const chainlinkPrice = await fetchChainlinkPrice(asset, eventStartTime);
  if (chainlinkPrice) {
    openingPriceCache[cacheKey] = { price: chainlinkPrice, timestamp: Date.now() };
    return chainlinkPrice;
  }

  const startSeconds = Math.floor(eventStartTime / 1000);

  try {
    const ccResponse = await fetch(
      `https://min-api.cryptocompare.com/data/v2/histominute?fsym=${assetUpper}&tsym=USD&limit=1&toTs=${startSeconds}`
    );
    if (ccResponse.ok) {
      const ccData = await ccResponse.json();
      if (ccData.Response === 'Success' && ccData.Data?.Data) {
        const candles = ccData.Data.Data;
        const targetCandle = candles.find((c: any) => c.time === startSeconds);
        if (targetCandle) {
          const openPrice = targetCandle.open;
          openingPriceCache[cacheKey] = { price: openPrice, timestamp: Date.now() };
          return openPrice;
        }
        if (candles.length > 0) {
          const lastCandle = candles[candles.length - 1];
          const openPrice = lastCandle.open;
          openingPriceCache[cacheKey] = { price: openPrice, timestamp: Date.now() };
          return openPrice;
        }
      }
    }
  } catch (e) {
    console.error(`CryptoCompare error for ${asset}:`, e);
  }

  const prices: number[] = [];

  try {
    const binanceSymbol = `${assetUpper}USDT`;
    const response = await fetch(
      `https://api.binance.com/api/v3/klines?symbol=${binanceSymbol}&interval=1m&startTime=${eventStartTime}&limit=1`
    );
    if (response.ok) {
      const klines = await response.json();
      if (klines && klines.length > 0 && !klines.code) {
        prices.push(parseFloat(klines[0][1]));
      }
    }
  } catch (e) {}

  try {
    const coinbaseIds: Record<string, string> = {
      'BTC': 'BTC-USD', 'ETH': 'ETH-USD', 'SOL': 'SOL-USD', 'XRP': 'XRP-USD'
    };
    const coinbaseId = coinbaseIds[assetUpper];
    if (coinbaseId) {
      const startDate = new Date(eventStartTime).toISOString();
      const endDate = new Date(eventStartTime + 60000).toISOString();
      const coinbaseResponse = await fetch(
        `https://api.exchange.coinbase.com/products/${coinbaseId}/candles?granularity=60&start=${startDate}&end=${endDate}`
      );
      if (coinbaseResponse.ok) {
        const candles = await coinbaseResponse.json();
        if (candles && candles.length > 0) {
          prices.push(parseFloat(candles[0][3]));
        }
      }
    }
  } catch (e) {}

  if (prices.length === 0) {
    return null;
  }

  prices.sort((a, b) => a - b);
  const medianPrice = prices.length % 2 === 0
    ? (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
    : prices[Math.floor(prices.length / 2)];

  openingPriceCache[cacheKey] = { price: medianPrice, timestamp: Date.now() };
  return medianPrice;
}

async function fetchClobQuote(tokenId: string, clobApi: string): Promise<ClobQuote> {
  const cacheKey = `${clobApi}:${tokenId}`;
  const cached = clobQuoteCache[cacheKey];
  if (cached && Date.now() - cached.timestamp < PRICE_CACHE_TTL) {
    return cached.quote;
  }

  const quote: ClobQuote = {
    midpoint: null,
    bestBid: null,
    bestAsk: null,
  };

  try {
    const orderBook = await fetchOrderBook(tokenId, clobApi);
    const bestBid = parseFloat(String(orderBook?.bids?.[0]?.price || ""));
    const bestAsk = parseFloat(String(orderBook?.asks?.[0]?.price || ""));

    if (Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid > 0 && bestAsk > 0) {
      quote.bestBid = bestBid;
      quote.bestAsk = bestAsk;
      quote.midpoint = (bestBid + bestAsk) / 2;
    }

    if (quote.midpoint === null) {
      const response = await fetch(`${clobApi}/midpoint?token_id=${tokenId}`, {
        headers: { "Accept": "application/json" }
      });
      if (response.ok) {
        const data = await response.json();
        const midpoint = data.mid ? parseFloat(data.mid) : null;
        quote.midpoint = Number.isFinite(Number(midpoint)) ? Number(midpoint) : null;
      }
    }
  } catch (error) {
    console.error("Error fetching CLOB quote:", error);
  }

  clobQuoteCache[cacheKey] = {
    quote,
    timestamp: Date.now(),
  };
  return quote;
}

async function fetchMarketData(
  slug: string,
  asset: string,
  marketType: string,
  livePrices: Record<string, number>,
  indicators?: TechnicalIndicators,
  supabase?: any,
  gammaApi: string = 'https://gamma-api.polymarket.com',
  clobApi: string = 'https://clob.polymarket.com'
): Promise<MarketData | null> {
  try {
    const events = await fetchEventsBySlug(slug, gammaApi);
    if (!events?.length || !events[0].markets?.length) return null;

    const event = events[0];
    const market = event.markets[0];

    let upPrice = 50;
    let downPrice = 50;
    let upBestBid: number | null = null;
    let upBestAsk: number | null = null;
    let downBestBid: number | null = null;
    let downBestAsk: number | null = null;

    let clobTokenIds: string[] = [];
    if (market.clobTokenIds) {
      try {
        clobTokenIds = typeof market.clobTokenIds === 'string'
          ? JSON.parse(market.clobTokenIds)
          : market.clobTokenIds;
      } catch (e) {
        console.error("Error parsing clobTokenIds:", e);
      }
    }

    const bestBidRaw = parseFloat(String(
      market.bestBid ??
      market.best_bid ??
      market.best_bid_price ??
      ""
    ));
    const bestAskRaw = parseFloat(String(
      market.bestAsk ??
      market.best_ask ??
      market.best_ask_price ??
      ""
    ));

    if (clobTokenIds.length >= 2) {
      const [upQuote, downQuote] = await Promise.all([
        fetchClobQuote(clobTokenIds[0], clobApi),
        fetchClobQuote(clobTokenIds[1], clobApi),
      ]);

      upBestBid = upQuote.bestBid;
      upBestAsk = upQuote.bestAsk;
      downBestBid = downQuote.bestBid;
      downBestAsk = downQuote.bestAsk;

      if (upQuote.midpoint !== null) {
        upPrice = Math.round(upQuote.midpoint * 100);
      }

      if (downQuote.midpoint !== null) {
        downPrice = Math.round(downQuote.midpoint * 100);
      }

      if (upQuote.midpoint !== null && downQuote.midpoint === null) {
        downPrice = Math.round((1 - upQuote.midpoint) * 100);
      } else if (downQuote.midpoint !== null && upQuote.midpoint === null) {
        upPrice = Math.round((1 - downQuote.midpoint) * 100);
      }
    }

    if ((upPrice === 50 && downPrice === 50) && Number.isFinite(bestBidRaw) && Number.isFinite(bestAskRaw) && bestBidRaw > 0 && bestAskRaw > 0) {
      upBestBid = bestBidRaw;
      upBestAsk = bestAskRaw;
      downBestBid = 1 - bestAskRaw;
      downBestAsk = 1 - bestBidRaw;
      upPrice = Math.round(((bestBidRaw + bestAskRaw) / 2) * 100);
      downPrice = Math.round((1 - ((bestBidRaw + bestAskRaw) / 2)) * 100);
    }

    if (upPrice === 50 && downPrice === 50) {
      if (market.outcomePrices) {
        try {
          const prices = typeof market.outcomePrices === 'string'
            ? JSON.parse(market.outcomePrices)
            : market.outcomePrices;
          upPrice = Math.round(parseFloat(prices[0]) * 100);
          downPrice = Math.round(parseFloat(prices[1]) * 100);
          upBestBid = upBestBid ?? parseFloat(prices[0]);
          upBestAsk = upBestAsk ?? parseFloat(prices[0]);
          downBestBid = downBestBid ?? parseFloat(prices[1]);
          downBestAsk = downBestAsk ?? parseFloat(prices[1]);
        } catch (e) {
          console.error("Error parsing outcomePrices:", e);
        }
      }
    }

    const eventStartTime = market.eventStartTime ? new Date(market.eventStartTime).getTime() : null;
    const eventEndTime = new Date(market.endDate).getTime();
    const now = Date.now();
    const timeLeft = Math.max(0, Math.floor((eventEndTime - now) / 1000));

    const assetUpper = asset.toUpperCase();
    const livePrice = livePrices[assetUpper] || 0;

    let openingPrice = 0;

    if (eventStartTime && eventStartTime <= now) {
      openingPrice = await fetchOpeningPrice(asset, marketType, eventStartTime) || livePrice;
    } else {
      openingPrice = livePrice;
    }

    const percentDiff = openingPrice > 0
      ? ((livePrice - openingPrice) / openingPrice) * 100
      : 0;

    const volume = market.volumeNum || parseFloat(market.volume) || 0;
    const quartile = calculateQuartile(volume, marketType);

    const direction = livePrice >= openingPrice ? 'UP' : 'DOWN';

    let aiAnalysis: any = null;
    if (supabase) {
      aiAnalysis = await getAIAnalysisForMarket(supabase, assetUpper, marketType);
    }

    const reversalResult = calculateReversalProbability(
      percentDiff,
      livePrice,
      openingPrice,
      timeLeft,
      marketType,
      direction,
      indicators,
      aiAnalysis
    );

    return {
      market_id: market.id || slug,
      asset: assetUpper,
      market_type: marketType,
      direction,
      question: market.question || '',
      up_price: upPrice,
      down_price: downPrice,
      crypto_price: livePrice,
      opening_price: openingPrice,
      target_price: openingPrice,
      percent_diff: percentDiff,
      time_left: timeLeft,
      is_active: market.active !== false && timeLeft > 0,
      buy_signal: false,
      sell_signal: false,
      reversal_prob: reversalResult.probability,
      ai_reversal_prob: reversalResult.probability,
      ai_analysis_summary: reversalResult.summary,
      volume,
      quartile,
      raw_data: {
        slug,
        eventStartTime: market.eventStartTime,
        endDate: market.endDate,
        clobTokenIds: clobTokenIds,
        bestBid: market.bestBid,
        bestAsk: market.bestAsk,
        upBestBid,
        upBestAsk,
        downBestBid,
        downBestAsk,
        lastTradePrice: market.lastTradePrice,
        negRisk: market.negRisk || market.neg_risk || false,
        indicators: indicators ? {
          rsi: indicators.rsi,
          macd: indicators.macd_histogram,
          momentum: indicators.momentum
        } : null
      }
    };
  } catch (error) {
    console.error(`Error fetching market data for ${slug}:`, error);
    return null;
  }
}

function getTotalDuration(marketType: string): number {
  const durations: Record<string, number> = {
    '5M': 5 * 60, '5m': 5 * 60,
    '15M': 15 * 60, '15m': 15 * 60,
    '1H': 60 * 60, '1h': 60 * 60,
    '4H': 4 * 60 * 60, '4h': 4 * 60 * 60
  };
  return durations[marketType] || 15 * 60;
}

function calculateQuartile(volume: number, marketType: string): number {
  const thresholds: Record<string, number[]> = {
    '5M': [500, 2000, 5000], '5m': [500, 2000, 5000],
    '15M': [1000, 5000, 15000], '15m': [1000, 5000, 15000],
    '1H': [5000, 20000, 50000], '1h': [5000, 20000, 50000],
    '4H': [10000, 50000, 150000], '4h': [10000, 50000, 150000]
  };

  const t = thresholds[marketType] || thresholds['15M'];

  if (volume < t[0]) return 1;
  if (volume < t[1]) return 2;
  if (volume < t[2]) return 3;
  return 4;
}

function calculateReversalProbability(
  percentDiff: number,
  livePrice: number,
  openingPrice: number,
  timeLeft: number,
  marketType: string,
  direction: string,
  indicators: TechnicalIndicators | undefined,
  aiAnalysis: any | null
): { probability: number; summary: string } {
  const signals: string[] = [];

  if (timeLeft <= 1) {
    return { probability: 1, summary: "Closing" };
  }

  const totalDuration = getTotalDuration(marketType);
  const timeElapsed = totalDuration - timeLeft;
  const timeProgress = totalDuration > 0 ? Math.min(1, timeElapsed / totalDuration) : 0;
  const timeRemaining = 1 - timeProgress;
  const absDiff = Math.abs(percentDiff);

  let baseProb = 50;

  if (absDiff < 0.01) {
    baseProb = 50;
    signals.push("Flat");
  } else if (absDiff < 0.03) {
    baseProb = 45;
    signals.push("Tight");
  } else if (absDiff < 0.05) {
    baseProb = 38;
  } else if (absDiff < 0.10) {
    baseProb = 30;
  } else if (absDiff < 0.20) {
    baseProb = 22;
  } else if (absDiff < 0.35) {
    baseProb = 15;
  } else if (absDiff < 0.50) {
    baseProb = 10;
    signals.push("Strong");
  } else {
    baseProb = 5;
    signals.push("V.Strong");
  }

  let timeMultiplier = 1.0;
  if (timeProgress < 0.10) {
    timeMultiplier = 1.4;
  } else if (timeProgress < 0.25) {
    timeMultiplier = 1.25;
  } else if (timeProgress < 0.50) {
    timeMultiplier = 1.1;
  } else if (timeProgress < 0.75) {
    timeMultiplier = 0.9;
  } else if (timeProgress < 0.90) {
    timeMultiplier = 0.7;
  } else {
    timeMultiplier = 0.4;
    signals.push("Late");
  }

  let rsiAdjustment = 0;
  let macdAdjustment = 0;
  let momentumAdjustment = 0;

  if (indicators) {
    const rsi = indicators.rsi;
    const macdHist = indicators.macd_histogram;
    const momentum = indicators.momentum;

    if (direction === 'UP') {
      if (rsi > 80) {
        rsiAdjustment = 20;
        signals.push("OB");
      } else if (rsi > 70) {
        rsiAdjustment = 12;
      } else if (rsi > 60) {
        rsiAdjustment = 5;
      } else if (rsi < 30) {
        rsiAdjustment = -15;
        signals.push("OS");
      } else if (rsi < 40) {
        rsiAdjustment = -8;
      }

      if (macdHist < -0.5) {
        macdAdjustment = 12;
        signals.push("MACD-");
      } else if (macdHist < -0.1) {
        macdAdjustment = 6;
      } else if (macdHist > 0.5) {
        macdAdjustment = -10;
      } else if (macdHist > 0.1) {
        macdAdjustment = -5;
      }

      if (momentum < -0.3) {
        momentumAdjustment = 10;
      } else if (momentum < -0.1) {
        momentumAdjustment = 5;
      } else if (momentum > 0.3) {
        momentumAdjustment = -8;
      } else if (momentum > 0.1) {
        momentumAdjustment = -4;
      }
    } else {
      if (rsi < 20) {
        rsiAdjustment = 20;
        signals.push("OS");
      } else if (rsi < 30) {
        rsiAdjustment = 12;
      } else if (rsi < 40) {
        rsiAdjustment = 5;
      } else if (rsi > 70) {
        rsiAdjustment = -15;
        signals.push("OB");
      } else if (rsi > 60) {
        rsiAdjustment = -8;
      }

      if (macdHist > 0.5) {
        macdAdjustment = 12;
        signals.push("MACD+");
      } else if (macdHist > 0.1) {
        macdAdjustment = 6;
      } else if (macdHist < -0.5) {
        macdAdjustment = -10;
      } else if (macdHist < -0.1) {
        macdAdjustment = -5;
      }

      if (momentum > 0.3) {
        momentumAdjustment = 10;
      } else if (momentum > 0.1) {
        momentumAdjustment = 5;
      } else if (momentum < -0.3) {
        momentumAdjustment = -8;
      } else if (momentum < -0.1) {
        momentumAdjustment = -4;
      }
    }
  }

  let aiAdjustment = 0;
  if (aiAnalysis && aiAnalysis.confidence > 0.3) {
    const aiThresholds = aiAnalysis.reversal_thresholds || {};
    const volatilityProfile = aiAnalysis.volatility_profile || {};
    const trendAnalysis = aiAnalysis.trend_analysis || {};

    if (volatilityProfile.current_regime === 'high') {
      aiAdjustment += 8;
    } else if (volatilityProfile.current_regime === 'low') {
      aiAdjustment -= 5;
    }

    if (indicators) {
      const rsi = indicators.rsi;
      const rsiOB = aiThresholds.rsi_overbought || 70;
      const rsiOS = aiThresholds.rsi_oversold || 30;

      if (direction === 'UP' && rsi > rsiOB + 5) {
        aiAdjustment += 8;
      } else if (direction === 'DOWN' && rsi < rsiOS - 5) {
        aiAdjustment += 8;
      }
    }

    const shortTrend = trendAnalysis.short_term;
    if (direction === 'UP' && shortTrend === 'bearish') {
      aiAdjustment += 10;
    } else if (direction === 'DOWN' && shortTrend === 'bullish') {
      aiAdjustment += 10;
    } else if (direction === 'UP' && shortTrend === 'bullish') {
      aiAdjustment -= 8;
    } else if (direction === 'DOWN' && shortTrend === 'bearish') {
      aiAdjustment -= 8;
    }

    aiAdjustment = aiAdjustment * (aiAnalysis.confidence || 0.5);
  }

  const volatilityFactor = getVolatilityFactor(marketType);
  const indicatorTotal = (rsiAdjustment + macdAdjustment + momentumAdjustment + aiAdjustment) * volatilityFactor;

  let probability = (baseProb * timeMultiplier) + indicatorTotal;

  if (timeProgress > 0.85 && absDiff > 0.15) {
    probability *= 0.5;
  }

  if (absDiff < 0.02 && timeProgress < 0.30) {
    probability = Math.max(probability, 40);
  }

  probability = Math.max(2, Math.min(85, probability));

  const uniqueSignals = [...new Set(signals)].slice(0, 3);
  const summary = uniqueSignals.length > 0
    ? uniqueSignals.join(", ")
    : (probability < 25 ? "Holding" : probability > 50 ? "Volatile" : "Neutral");

  return { probability: probability / 100, summary };
}

function getVolatilityFactor(marketType: string): number {
  const factors: Record<string, number> = {
    '5M': 1.3, '5m': 1.3,
    '15M': 1.15, '15m': 1.15,
    '1H': 1.0, '1h': 1.0,
    '4H': 0.85, '4h': 0.85
  };
  return factors[marketType] || 1.0;
}

async function getAIAnalysisForMarket(
  supabase: any,
  asset: string,
  marketType: string
): Promise<any | null> {
  const timeframeMap: Record<string, string> = {
    '5M': '15m', '5m': '15m',
    '15M': '15m', '15m': '15m',
    '1H': '1h', '1h': '1h',
    '4H': '4h', '4h': '4h',
    '1D': '1d', '1d': '1d'
  };

  const timeframe = timeframeMap[marketType] || '15m';
  const cacheKey = `${asset}_${timeframe}`;
  const now = Date.now();

  if (aiAnalysisCache[cacheKey] && (now - aiAnalysisCache[cacheKey].timestamp) < AI_ANALYSIS_CACHE_TTL) {
    return aiAnalysisCache[cacheKey].analysis;
  }

  try {
    const { data } = await supabase
      .from("ai_analysis_cache")
      .select("analysis_result")
      .eq("asset", asset.toUpperCase())
      .eq("timeframe", timeframe)
      .eq("analysis_type", "full_180d")
      .maybeSingle();

    if (data?.analysis_result) {
      aiAnalysisCache[cacheKey] = { analysis: data.analysis_result, timestamp: now };
      return data.analysis_result;
    }
  } catch (e) {
    console.error(`Error fetching AI analysis for ${asset} ${timeframe}:`, e);
  }

  return null;
}

function getMarketSlug(asset: string, marketType: string): string | null {
  const intervalMap: Record<string, string> = {
    '15M': '15m', '1H': '1h', '4H': '4h', '5M': '5m',
    '15m': '15m', '1h': '1h', '4h': '4h', '5m': '5m'
  };

  const interval = intervalMap[marketType];
  if (!interval) return null;

  const assetLower = asset.toLowerCase();
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (interval === '5m' || interval === '15m') {
    const minutes = parseInt(interval);
    const intervalSeconds = minutes * 60;
    const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
    return `${assetLower}-updown-${interval}-${timestamp}`;
  }

  if (interval === '4h') {
    const intervalSeconds = 4 * 3600;
    const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
    return `${assetLower}-updown-4h-${timestamp}`;
  }

  if (interval === '1h') {
    const assetNameMap: Record<string, string> = {
      'btc': 'bitcoin', 'eth': 'ethereum', 'sol': 'solana', 'xrp': 'xrp'
    };

    const fullName = assetNameMap[assetLower] || assetLower;
    const currentHour = new Date();
    currentHour.setMinutes(0, 0, 0);

    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      hour12: true
    });

    const parts = formatter.formatToParts(currentHour);
    let month = '', day = '', year = '', hour = '', ampm = '';

    for (const p of parts) {
      if (p.type === 'month') month = p.value.toLowerCase();
      if (p.type === 'day') day = p.value;
      if (p.type === 'year') year = p.value;
      if (p.type === 'hour') hour = p.value;
      if (p.type === 'dayPeriod') ampm = p.value.toLowerCase();
    }

    return `${fullName}-up-or-down-${month}-${day}-${year}-${hour}${ampm}-et`;
  }

  return null;
}
