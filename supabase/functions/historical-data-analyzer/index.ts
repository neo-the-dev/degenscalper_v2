import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, requireAuthenticatedUser } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey",
};

const ASSETS = ["BTC", "ETH", "SOL", "XRP"] as const;
type Asset = (typeof ASSETS)[number];

const BINANCE_SYMBOLS: Record<Asset, string> = {
  BTC: "BTCUSDT",
  ETH: "ETHUSDT",
  SOL: "SOLUSDT",
  XRP: "XRPUSDT",
};

const TIMEFRAMES = ["5m", "15m", "1h", "4h", "1d"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

const TIMEFRAME_CONFIG: Record<Timeframe, { interval: string; ms: number; candlesFor180Days: number }> = {
  "5m": { interval: "5m", ms: 5 * 60 * 1000, candlesFor180Days: 180 * 24 * 12 },
  "15m": { interval: "15m", ms: 15 * 60 * 1000, candlesFor180Days: 180 * 24 * 4 },
  "1h": { interval: "1h", ms: 60 * 60 * 1000, candlesFor180Days: 180 * 24 },
  "4h": { interval: "4h", ms: 4 * 60 * 60 * 1000, candlesFor180Days: 180 * 6 },
  "1d": { interval: "1d", ms: 24 * 60 * 60 * 1000, candlesFor180Days: 180 },
};

const DAYS_TO_ANALYZE = 180;
const CANDLES_PER_REQUEST = 1000;

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface CandleWithIndicators extends Candle {
  rsi: number | null;
  macd_line: number | null;
  macd_signal: number | null;
  macd_histogram: number | null;
  bb_upper: number | null;
  bb_middle: number | null;
  bb_lower: number | null;
  ema_20: number | null;
  sma_50: number | null;
  sma_200: number | null;
  stochastic_k: number | null;
  stochastic_d: number | null;
  atr: number | null;
  obv: number | null;
  adx: number | null;
  cci: number | null;
  vwap: number | null;
  williams_r: number | null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const auth = await requireAuthenticatedUser(req, corsHeaders);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const openaiKey = Deno.env.get("OPENAI_API_KEY");

    if (!openaiKey) {
      return new Response(
        JSON.stringify({ error: "OPENAI_API_KEY not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const requestedAsset = body.asset as Asset | undefined;
    const requestedTimeframe = body.timeframe as Timeframe | undefined;
    if (body.userId && body.userId !== auth.user.id) {
      return jsonResponse({ error: "Forbidden" }, corsHeaders, 403);
    }
    const userId = auth.user.id;
    const incrementalOnly = body.incrementalOnly === true;

    const assetsToProcess = requestedAsset ? [requestedAsset] : [...ASSETS];
    const timeframesToProcess = requestedTimeframe ? [requestedTimeframe] : [...TIMEFRAMES];
    const results: Record<string, any> = {};

    for (const asset of assetsToProcess) {
      results[asset] = {};

      for (const timeframe of timeframesToProcess) {
        const tfKey = `${asset}_${timeframe}`;

        try {
          await updateStatus(supabase, asset, timeframe, "fetching_candles", 0,
            `Fetching 180 days of ${timeframe} candles for ${asset}...`, userId);

          const existingLastTimestamp = await getLastCandleTimestamp(supabase, asset, timeframe);
          const newCandleCount = await fetchAndStoreBinanceCandles(supabase, asset, timeframe, existingLastTimestamp);

          const { data: existingCache } = await supabase
            .from("ai_analysis_cache")
            .select("id")
            .eq("asset", asset)
            .eq("timeframe", timeframe)
            .eq("analysis_type", "full_180d")
            .maybeSingle();

          if (incrementalOnly && newCandleCount === 0 && existingLastTimestamp && existingCache) {
            const totalCount = await getCandleCount(supabase, asset, timeframe);
            await updateStatus(supabase, asset, timeframe, "completed", 100,
              `${asset} ${timeframe} data up to date (${totalCount.toLocaleString()} candles)`, userId);
            results[asset][timeframe] = { status: "up_to_date", candles: totalCount };
            continue;
          }

          const totalCount = await getCandleCount(supabase, asset, timeframe);
          await updateStatus(supabase, asset, timeframe, "computing_indicators", 40,
            `Computing indicators for ${totalCount.toLocaleString()} ${asset} ${timeframe} candles...`, userId);

          await computeAndStoreIndicators(supabase, asset, timeframe);

          await updateStatus(supabase, asset, timeframe, "analyzing_ai", 70,
            `Sending ${asset} ${timeframe} data to OpenAI for pattern analysis...`, userId);

          const candlesToSend = getAICandleCount(timeframe);
          const recentCandles = await getRecentCandlesWithIndicators(supabase, asset, timeframe, candlesToSend);
          const aiAnalysis = await analyzeWithOpenAI(openaiKey, asset, timeframe, recentCandles);

          const lastTs = await getLastCandleTimestamp(supabase, asset, timeframe);
          await storeAnalysis(supabase, asset, timeframe, aiAnalysis, totalCount, lastTs);

          await updateStatus(supabase, asset, timeframe, "completed", 100,
            `${asset} ${timeframe} complete: ${totalCount.toLocaleString()} candles analyzed`, userId);

          results[asset][timeframe] = {
            status: "completed",
            new_candles: newCandleCount,
            total_candles: totalCount,
            analysis_keys: Object.keys(aiAnalysis),
          };
        } catch (assetError: any) {
          console.error(`Error processing ${tfKey}:`, assetError);
          await updateStatus(supabase, asset, timeframe, "failed", 0,
            `${asset} ${timeframe} analysis failed: ${assetError.message}`, userId);
          results[asset][timeframe] = { status: "failed", error: assetError.message };
        }
      }
    }

    return new Response(JSON.stringify({ results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error: any) {
    console.error("Historical analyzer error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

function getAICandleCount(timeframe: Timeframe): number {
  switch (timeframe) {
    case "5m": return 2016;
    case "15m": return 2016;
    case "1h": return 720;
    case "4h": return 360;
    case "1d": return 180;
    default: return 500;
  }
}

async function getCandleCount(supabase: any, asset: string, timeframe: string): Promise<number> {
  const { count } = await supabase
    .from("ai_historical_candles")
    .select("id", { count: "exact", head: true })
    .eq("asset", asset)
    .eq("timeframe", timeframe);
  return count || 0;
}

async function getLastCandleTimestamp(supabase: any, asset: string, timeframe: string): Promise<number | null> {
  const { data } = await supabase
    .from("ai_historical_candles")
    .select("timestamp")
    .eq("asset", asset)
    .eq("timeframe", timeframe)
    .order("timestamp", { ascending: false })
    .limit(1)
    .maybeSingle();

  return data ? new Date(data.timestamp).getTime() : null;
}

async function getRecentCandlesWithIndicators(
  supabase: any,
  asset: string,
  timeframe: string,
  count: number
): Promise<CandleWithIndicators[]> {
  const { data } = await supabase
    .from("ai_historical_candles")
    .select("*")
    .eq("asset", asset)
    .eq("timeframe", timeframe)
    .order("timestamp", { ascending: false })
    .limit(count);

  if (!data || data.length === 0) return [];

  return data.reverse().map((c: any) => ({
    timestamp: new Date(c.timestamp).getTime(),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume),
    rsi: c.rsi != null ? Number(c.rsi) : null,
    macd_line: c.macd_line != null ? Number(c.macd_line) : null,
    macd_signal: c.macd_signal != null ? Number(c.macd_signal) : null,
    macd_histogram: c.macd_histogram != null ? Number(c.macd_histogram) : null,
    bb_upper: c.bb_upper != null ? Number(c.bb_upper) : null,
    bb_middle: c.bb_middle != null ? Number(c.bb_middle) : null,
    bb_lower: c.bb_lower != null ? Number(c.bb_lower) : null,
    ema_20: c.ema_20 != null ? Number(c.ema_20) : null,
    sma_50: c.sma_50 != null ? Number(c.sma_50) : null,
    sma_200: c.sma_200 != null ? Number(c.sma_200) : null,
    stochastic_k: c.stochastic_k != null ? Number(c.stochastic_k) : null,
    stochastic_d: c.stochastic_d != null ? Number(c.stochastic_d) : null,
    atr: c.atr != null ? Number(c.atr) : null,
    obv: c.obv != null ? Number(c.obv) : null,
    adx: c.adx != null ? Number(c.adx) : null,
    cci: c.cci != null ? Number(c.cci) : null,
    vwap: c.vwap != null ? Number(c.vwap) : null,
    williams_r: c.williams_r != null ? Number(c.williams_r) : null,
  }));
}

async function fetchAndStoreBinanceCandles(
  supabase: any,
  asset: Asset,
  timeframe: Timeframe,
  afterTimestamp: number | null
): Promise<number> {
  const symbol = BINANCE_SYMBOLS[asset];
  const config = TIMEFRAME_CONFIG[timeframe];
  let totalStored = 0;
  let retryCount = 0;
  const maxRetries = 3;
  const maxRequests = 200;
  let requestCount = 0;

  let startTime = afterTimestamp
    ? afterTimestamp + config.ms
    : Date.now() - DAYS_TO_ANALYZE * 24 * 60 * 60 * 1000;

  const endTime = Date.now();

  while (startTime < endTime && requestCount < maxRequests) {
    try {
      requestCount++;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${config.interval}&startTime=${startTime}&limit=${CANDLES_PER_REQUEST}`;
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (!resp.ok) {
        if (resp.status === 429) {
          console.log(`Rate limited for ${asset} ${timeframe}, waiting...`);
          await new Promise((r) => setTimeout(r, 3000));
          retryCount++;
          if (retryCount > maxRetries) {
            console.error(`Max retries exceeded for ${asset} ${timeframe}`);
            break;
          }
          continue;
        }
        console.error(`Binance error for ${asset} ${timeframe}: ${resp.status}`);
        break;
      }

      retryCount = 0;
      const klines = await resp.json();
      if (!klines || !Array.isArray(klines) || klines.length === 0) break;

      const validCandles: Candle[] = [];
      for (const k of klines) {
        if (!Array.isArray(k) || k.length < 6) continue;
        const open = parseFloat(k[1]);
        const high = parseFloat(k[2]);
        const low = parseFloat(k[3]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[5]);
        if (isNaN(open) || isNaN(high) || isNaN(low) || isNaN(close) || isNaN(volume)) continue;
        validCandles.push({ timestamp: k[0], open, high, low, close, volume });
      }

      if (validCandles.length > 0) {
        await storeRawCandles(supabase, asset, timeframe, validCandles);
        totalStored += validCandles.length;
        startTime = validCandles[validCandles.length - 1].timestamp + config.ms;
      } else {
        break;
      }

      await new Promise((r) => setTimeout(r, 100));
    } catch (e: any) {
      if (e.name === 'AbortError') {
        console.error(`Timeout fetching ${asset} ${timeframe}, retrying...`);
        retryCount++;
        if (retryCount > maxRetries) {
          console.error(`Max retries exceeded for ${asset} ${timeframe} after timeout`);
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      console.error(`Binance fetch error for ${asset} ${timeframe}:`, e);
      break;
    }
  }

  console.log(`Fetched ${totalStored} candles for ${asset} ${timeframe} in ${requestCount} requests`);
  return totalStored;
}

async function storeRawCandles(
  supabase: any,
  asset: string,
  timeframe: string,
  candles: Candle[]
): Promise<void> {
  const batchSize = 500;
  for (let i = 0; i < candles.length; i += batchSize) {
    const batch = candles.slice(i, i + batchSize);
    const records = batch.map((c) => ({
      asset,
      timeframe,
      timestamp: new Date(c.timestamp).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));

    const { error } = await supabase
      .from("ai_historical_candles")
      .upsert(records, { onConflict: "asset,timeframe,timestamp" });

    if (error) console.error(`Store raw candles error for ${asset} ${timeframe} batch ${i}:`, error);
  }
}

async function computeAndStoreIndicators(supabase: any, asset: string, timeframe: string): Promise<void> {
  const allCandles: Candle[] = [];
  let offset = 0;
  const pageSize = 5000;

  while (true) {
    const { data } = await supabase
      .from("ai_historical_candles")
      .select("timestamp, open, high, low, close, volume")
      .eq("asset", asset)
      .eq("timeframe", timeframe)
      .order("timestamp", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (!data || data.length === 0) break;

    for (const c of data) {
      allCandles.push({
        timestamp: new Date(c.timestamp).getTime(),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume),
      });
    }

    if (data.length < pageSize) break;
    offset += pageSize;
  }

  if (allCandles.length === 0) return;

  const withIndicators = computeIndicators(allCandles);

  const updateBatchSize = 500;
  for (let i = 0; i < withIndicators.length; i += updateBatchSize) {
    const batch = withIndicators.slice(i, i + updateBatchSize);
    const records = batch.map((c) => ({
      asset,
      timeframe,
      timestamp: new Date(c.timestamp).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      rsi: c.rsi,
      macd_line: c.macd_line,
      macd_signal: c.macd_signal,
      macd_histogram: c.macd_histogram,
      bb_upper: c.bb_upper,
      bb_middle: c.bb_middle,
      bb_lower: c.bb_lower,
      ema_20: c.ema_20,
      sma_50: c.sma_50,
      sma_200: c.sma_200,
      stochastic_k: c.stochastic_k,
      stochastic_d: c.stochastic_d,
      atr: c.atr,
      obv: c.obv,
      adx: c.adx,
      cci: c.cci,
      vwap: c.vwap,
      williams_r: c.williams_r,
    }));

    const { error } = await supabase
      .from("ai_historical_candles")
      .upsert(records, { onConflict: "asset,timeframe,timestamp" });

    if (error) console.error(`Store indicators error for ${asset} ${timeframe} batch ${i}:`, error);
  }
}

function computeIndicators(candles: Candle[]): CandleWithIndicators[] {
  const result: CandleWithIndicators[] = [];
  let prevEma20 = 0;
  let prevObv = 0;

  const rsiPeriod = 14;
  let prevAvgGain = 0;
  let prevAvgLoss = 0;

  const macdFast = 12;
  const macdSlow = 26;
  const macdSignalPeriod = 9;
  let emaFast = 0;
  let emaSlow = 0;
  let macdCount = 0;
  let emaSignal = 0;

  const stochPeriod = 14;
  const stochSmooth = 3;
  const rawKHistory: number[] = [];

  const atrPeriod = 14;
  let prevAtr = 0;

  const adxPeriod = 14;
  let smoothPlusDM = 0;
  let smoothMinusDM = 0;
  let smoothTR = 0;
  const dxHistory: number[] = [];
  let prevAdx = 0;

  const cciPeriod = 20;
  const bbPeriod = 20;

  let vwapCumVP = 0;
  let vwapCumVol = 0;
  let vwapDayStart = 0;

  const sma50Buffer: number[] = [];
  const sma200Buffer: number[] = [];
  let sma50Sum = 0;
  let sma200Sum = 0;

  const bbBuffer: number[] = [];
  let bbSum = 0;

  const stochHighBuffer: number[] = [];
  const stochLowBuffer: number[] = [];

  const cciBuffer: number[] = [];
  let cciSum = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c || c.close == null || c.high == null || c.low == null || c.open == null) continue;

    const entry: CandleWithIndicators = {
      ...c,
      rsi: null, macd_line: null, macd_signal: null, macd_histogram: null,
      bb_upper: null, bb_middle: null, bb_lower: null,
      ema_20: null, sma_50: null, sma_200: null,
      stochastic_k: null, stochastic_d: null,
      atr: null, obv: null, adx: null, cci: null, vwap: null, williams_r: null,
    };

    if (i > 0) {
      const prev = candles[i - 1];
      if (prev && prev.close != null) {
        const change = c.close - prev.close;
        const gain = change > 0 ? change : 0;
        const loss = change < 0 ? -change : 0;

        if (i < rsiPeriod) {
          prevAvgGain = ((prevAvgGain * (i - 1)) + gain) / i;
          prevAvgLoss = ((prevAvgLoss * (i - 1)) + loss) / i;
        } else {
          prevAvgGain = (prevAvgGain * (rsiPeriod - 1) + gain) / rsiPeriod;
          prevAvgLoss = (prevAvgLoss * (rsiPeriod - 1) + loss) / rsiPeriod;
        }

        if (i >= rsiPeriod) {
          entry.rsi = prevAvgLoss === 0 ? 100 : 100 - (100 / (1 + prevAvgGain / prevAvgLoss));
        }
      }
    }

    if (i === 0) {
      prevEma20 = c.close;
    } else {
      const k20 = 2 / (20 + 1);
      prevEma20 = c.close * k20 + prevEma20 * (1 - k20);
    }
    entry.ema_20 = prevEma20;

    sma50Buffer.push(c.close);
    sma50Sum += c.close;
    if (sma50Buffer.length > 50) {
      sma50Sum -= sma50Buffer.shift()!;
    }
    if (sma50Buffer.length >= 50) {
      entry.sma_50 = sma50Sum / 50;
    }

    sma200Buffer.push(c.close);
    sma200Sum += c.close;
    if (sma200Buffer.length > 200) {
      sma200Sum -= sma200Buffer.shift()!;
    }
    if (sma200Buffer.length >= 200) {
      entry.sma_200 = sma200Sum / 200;
    }

    if (i === 0) {
      emaFast = c.close;
      emaSlow = c.close;
    } else {
      const kFast = 2 / (macdFast + 1);
      const kSlow = 2 / (macdSlow + 1);
      emaFast = c.close * kFast + emaFast * (1 - kFast);
      emaSlow = c.close * kSlow + emaSlow * (1 - kSlow);
    }
    if (i >= macdSlow - 1) {
      const macdVal = emaFast - emaSlow;
      macdCount++;
      if (macdCount === 1) {
        emaSignal = macdVal;
      } else {
        const kSig = 2 / (macdSignalPeriod + 1);
        emaSignal = macdVal * kSig + emaSignal * (1 - kSig);
      }
      entry.macd_line = macdVal;
      entry.macd_signal = emaSignal;
      entry.macd_histogram = macdVal - emaSignal;
    }

    bbBuffer.push(c.close);
    bbSum += c.close;
    if (bbBuffer.length > bbPeriod) {
      bbSum -= bbBuffer.shift()!;
    }
    if (bbBuffer.length >= bbPeriod) {
      const sma = bbSum / bbPeriod;
      let variance = 0;
      for (const val of bbBuffer) {
        variance += (val - sma) * (val - sma);
      }
      variance /= bbPeriod;
      const std = Math.sqrt(variance);
      entry.bb_upper = sma + 2 * std;
      entry.bb_middle = sma;
      entry.bb_lower = sma - 2 * std;
    }

    stochHighBuffer.push(c.high);
    stochLowBuffer.push(c.low);
    if (stochHighBuffer.length > stochPeriod) {
      stochHighBuffer.shift();
      stochLowBuffer.shift();
    }
    if (stochHighBuffer.length >= stochPeriod) {
      const lowestLow = Math.min(...stochLowBuffer);
      const highestHigh = Math.max(...stochHighBuffer);
      const rawK = highestHigh === lowestLow ? 50 : ((c.close - lowestLow) / (highestHigh - lowestLow)) * 100;
      rawKHistory.push(rawK);
      if (rawKHistory.length > stochSmooth + 10) rawKHistory.splice(0, rawKHistory.length - stochSmooth - 10);
      if (rawKHistory.length >= stochSmooth) {
        entry.stochastic_k = rawKHistory.slice(-stochSmooth).reduce((s, x) => s + x, 0) / stochSmooth;
        entry.stochastic_d = entry.stochastic_k;
      }
    }

    if (i > 0) {
      const prev = candles[i - 1];
      if (prev && prev.close != null) {
        const tr = Math.max(
          c.high - c.low,
          Math.abs(c.high - prev.close),
          Math.abs(c.low - prev.close)
        );
        if (i < atrPeriod) {
          prevAtr = ((prevAtr * (i - 1)) + tr) / i;
        } else {
          prevAtr = (prevAtr * (atrPeriod - 1) + tr) / atrPeriod;
        }
        if (i >= atrPeriod) entry.atr = prevAtr;
      }
    }

    if (i === 0) {
      prevObv = c.volume;
    } else {
      const prev = candles[i - 1];
      if (prev && prev.close != null) {
        if (c.close > prev.close) prevObv += c.volume;
        else if (c.close < prev.close) prevObv -= c.volume;
      }
    }
    entry.obv = prevObv;

    if (i > 0) {
      const prev = candles[i - 1];
      if (prev && prev.high != null && prev.low != null && prev.close != null) {
        const highDiff = c.high - prev.high;
        const lowDiff = prev.low - c.low;
        const plusDM = highDiff > lowDiff && highDiff > 0 ? highDiff : 0;
        const minusDM = lowDiff > highDiff && lowDiff > 0 ? lowDiff : 0;
        const tr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));

        if (i <= adxPeriod) {
          smoothPlusDM += plusDM;
          smoothMinusDM += minusDM;
          smoothTR += tr;
        } else {
          smoothPlusDM = smoothPlusDM - smoothPlusDM / adxPeriod + plusDM;
          smoothMinusDM = smoothMinusDM - smoothMinusDM / adxPeriod + minusDM;
          smoothTR = smoothTR - smoothTR / adxPeriod + tr;
        }

        if (i >= adxPeriod && smoothTR > 0) {
          const plusDI = (smoothPlusDM / smoothTR) * 100;
          const minusDI = (smoothMinusDM / smoothTR) * 100;
          const diSum = plusDI + minusDI;
          const dx = diSum > 0 ? (Math.abs(plusDI - minusDI) / diSum) * 100 : 0;
          dxHistory.push(dx);
          if (dxHistory.length > adxPeriod + 10) dxHistory.splice(0, dxHistory.length - adxPeriod - 10);

          if (dxHistory.length >= adxPeriod) {
            if (prevAdx === 0) {
              prevAdx = dxHistory.slice(-adxPeriod).reduce((s, x) => s + x, 0) / adxPeriod;
            } else {
              prevAdx = (prevAdx * (adxPeriod - 1) + dx) / adxPeriod;
            }
            entry.adx = prevAdx;
          }
        }
      }
    }

    const tp = (c.high + c.low + c.close) / 3;
    cciBuffer.push(tp);
    cciSum += tp;
    if (cciBuffer.length > cciPeriod) {
      cciSum -= cciBuffer.shift()!;
    }
    if (cciBuffer.length >= cciPeriod) {
      const tpSma = cciSum / cciPeriod;
      let meanDev = 0;
      for (const val of cciBuffer) {
        meanDev += Math.abs(val - tpSma);
      }
      meanDev /= cciPeriod;
      entry.cci = meanDev === 0 ? 0 : (tp - tpSma) / (0.015 * meanDev);
    }

    const dayStart = new Date(c.timestamp);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayStartMs = dayStart.getTime();
    if (dayStartMs !== vwapDayStart) {
      vwapCumVP = 0;
      vwapCumVol = 0;
      vwapDayStart = dayStartMs;
    }
    vwapCumVP += tp * c.volume;
    vwapCumVol += c.volume;
    entry.vwap = vwapCumVol > 0 ? vwapCumVP / vwapCumVol : c.close;

    if (stochHighBuffer.length >= 14) {
      const hh = Math.max(...stochHighBuffer);
      const ll = Math.min(...stochLowBuffer);
      entry.williams_r = hh === ll ? -50 : ((hh - c.close) / (hh - ll)) * -100;
    }

    result.push(entry);
  }

  return result;
}

async function analyzeWithOpenAI(
  apiKey: string,
  asset: string,
  timeframe: string,
  candles: CandleWithIndicators[]
): Promise<any> {
  const sampled = sampleCandles(candles, 200);
  const summary = buildAnalysisSummary(candles, sampled, timeframe);

  const timeframeDescription = getTimeframeDescription(timeframe);

  const prompt = `You are a quantitative analyst specializing in crypto prediction markets.
Analyze the following ${asset} ${timeframe} candle data spanning 180 days of historical data.

Your task: Determine reversal probability patterns for binary "Up or Down" prediction markets.
These markets ask: "Will ${asset} be UP or DOWN from its opening price at market close?"
This analysis is specifically for the ${timeframe} market timeframe (${timeframeDescription}).

Given data includes: OHLCV, RSI, MACD, Bollinger Bands, EMA20, SMA50, SMA200, Stochastic, ATR, ADX, CCI, VWAP, Williams %R.

${summary}

Based on this ${timeframe} data, provide a JSON response with these exact keys:
{
  "reversal_patterns": {
    "high_prob_conditions": "specific conditions when reversals are most likely for ${timeframe} timeframe",
    "low_prob_conditions": "conditions when price tends to continue trending for ${timeframe} timeframe",
    "avg_reversal_pct": 0.0,
    "time_decay_factor": 0.0
  },
  "indicator_weights": {
    "rsi": 0.0, "macd": 0.0, "bollinger": 0.0, "stochastic": 0.0,
    "adx": 0.0, "cci": 0.0, "vwap": 0.0, "williams_r": 0.0,
    "atr": 0.0, "obv": 0.0, "ema_sma_cross": 0.0, "price_momentum": 0.0
  },
  "volatility_profile": {
    "current_regime": "low|medium|high",
    "atr_percentile": 0.0,
    "bb_width_percentile": 0.0,
    "typical_range_pct": 0.0
  },
  "trend_analysis": {
    "short_term": "bullish|bearish|neutral",
    "medium_term": "bullish|bearish|neutral",
    "strength": 0.0
  },
  "reversal_thresholds": {
    "rsi_overbought": 0.0, "rsi_oversold": 0.0,
    "stoch_overbought": 0.0, "stoch_oversold": 0.0,
    "cci_overbought": 0.0, "cci_oversold": 0.0,
    "williams_r_overbought": 0.0, "williams_r_oversold": 0.0,
    "pct_change_extreme": 0.0
  },
  "base_reversal_probability": 0.0,
  "confidence": 0.0
}

All numeric indicator_weights should sum to 1.0.
base_reversal_probability should be 0.0-1.0 representing the baseline chance of reversal for ${asset} on ${timeframe} timeframe.
confidence is 0.0-1.0 for how confident you are in this analysis.
Respond ONLY with valid JSON, no markdown.`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: 2000,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!resp.ok) {
      const err = await resp.text();
      console.error("OpenAI error:", err);
      return getDefaultAnalysis(asset, timeframe);
    }

    const data = await resp.json();
    const content = data.choices?.[0]?.message?.content;

    if (!content) return getDefaultAnalysis(asset, timeframe);

    const cleaned = content.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    return JSON.parse(cleaned);
  } catch (e) {
    console.error("OpenAI parse error:", e);
    return getDefaultAnalysis(asset, timeframe);
  }
}

function getTimeframeDescription(timeframe: string): string {
  switch (timeframe) {
    case "15m": return "15-minute prediction markets";
    case "1h": return "1-hour prediction markets";
    case "4h": return "4-hour prediction markets";
    case "1d": return "daily prediction markets";
    default: return `${timeframe} prediction markets`;
  }
}

function sampleCandles(candles: CandleWithIndicators[], count: number): CandleWithIndicators[] {
  if (candles.length <= count) return candles;
  const step = Math.floor(candles.length / count);
  const sampled: CandleWithIndicators[] = [];
  for (let i = 0; i < candles.length; i += step) {
    sampled.push(candles[i]);
    if (sampled.length >= count) break;
  }
  if (sampled[sampled.length - 1] !== candles[candles.length - 1]) {
    sampled.push(candles[candles.length - 1]);
  }
  return sampled;
}

function buildAnalysisSummary(
  allCandles: CandleWithIndicators[],
  sampled: CandleWithIndicators[],
  timeframe: string
): string {
  const latest = allCandles[allCandles.length - 1];
  if (!latest) return "No candle data available.";

  const closes = allCandles.map((c) => c.close);
  const volumes = allCandles.map((c) => c.volume);
  const rsiValues = allCandles.filter((c) => c.rsi !== null).map((c) => c.rsi!);
  const atrValues = allCandles.filter((c) => c.atr !== null).map((c) => c.atr!);

  const priceHigh = Math.max(...closes);
  const priceLow = Math.min(...closes);
  const avgVolume = volumes.reduce((a, b) => a + b, 0) / volumes.length;

  const lines = [
    `SUMMARY STATISTICS (${allCandles.length} ${timeframe} candles):`,
    `Price range: $${priceLow.toFixed(2)} - $${priceHigh.toFixed(2)}, Current: $${latest.close.toFixed(2)}`,
    `Avg volume: ${avgVolume.toFixed(0)}`,
    `Latest RSI: ${latest.rsi?.toFixed(1) || "N/A"}, MACD: ${latest.macd_line?.toFixed(4) || "N/A"}, Signal: ${latest.macd_signal?.toFixed(4) || "N/A"}`,
    `Latest BB: Upper=${latest.bb_upper?.toFixed(2)}, Mid=${latest.bb_middle?.toFixed(2)}, Lower=${latest.bb_lower?.toFixed(2)}`,
    `Latest Stoch K: ${latest.stochastic_k?.toFixed(1)}, ADX: ${latest.adx?.toFixed(1)}, CCI: ${latest.cci?.toFixed(1)}`,
    `Latest ATR: ${latest.atr?.toFixed(4)}, VWAP: ${latest.vwap?.toFixed(2)}, Williams %R: ${latest.williams_r?.toFixed(1)}`,
    `EMA20: ${latest.ema_20?.toFixed(2)}, SMA50: ${latest.sma_50?.toFixed(2)}, SMA200: ${latest.sma_200?.toFixed(2)}`,
  ];

  if (rsiValues.length > 0) {
    lines.push(`RSI range: ${Math.min(...rsiValues).toFixed(1)} - ${Math.max(...rsiValues).toFixed(1)}, Avg: ${(rsiValues.reduce((a, b) => a + b, 0) / rsiValues.length).toFixed(1)}`);
  }
  if (atrValues.length > 0) {
    lines.push(`ATR range: ${Math.min(...atrValues).toFixed(4)} - ${Math.max(...atrValues).toFixed(4)}`);
  }

  lines.push("");
  lines.push(`SAMPLED DATA POINTS (timestamp, close, rsi, macd_hist, stoch_k, adx, cci, atr):`);

  for (const c of sampled) {
    lines.push(
      `${new Date(c.timestamp).toISOString()}, ${c.close.toFixed(2)}, ${c.rsi?.toFixed(1) || "-"}, ${c.macd_histogram?.toFixed(4) || "-"}, ${c.stochastic_k?.toFixed(1) || "-"}, ${c.adx?.toFixed(1) || "-"}, ${c.cci?.toFixed(1) || "-"}, ${c.atr?.toFixed(4) || "-"}`
    );
  }

  return lines.join("\n");
}

function getDefaultAnalysis(asset: string, timeframe: string): any {
  const baseProb = timeframe === "15m" ? 0.38 : timeframe === "1h" ? 0.32 : timeframe === "4h" ? 0.25 : 0.20;

  return {
    reversal_patterns: {
      high_prob_conditions: "RSI > 70 or < 30 with MACD divergence and BB breach",
      low_prob_conditions: "Strong trend with ADX > 30 and consistent volume",
      avg_reversal_pct: baseProb,
      time_decay_factor: 0.1,
    },
    indicator_weights: {
      rsi: 0.15, macd: 0.12, bollinger: 0.10, stochastic: 0.10,
      adx: 0.10, cci: 0.08, vwap: 0.08, williams_r: 0.07,
      atr: 0.07, obv: 0.05, ema_sma_cross: 0.04, price_momentum: 0.04,
    },
    volatility_profile: {
      current_regime: "medium",
      atr_percentile: 50,
      bb_width_percentile: 50,
      typical_range_pct: 1.5
    },
    trend_analysis: { short_term: "neutral", medium_term: "neutral", strength: 0.5 },
    reversal_thresholds: {
      rsi_overbought: 70, rsi_oversold: 30,
      stoch_overbought: 80, stoch_oversold: 20,
      cci_overbought: 100, cci_oversold: -100,
      williams_r_overbought: -20, williams_r_oversold: -80,
      pct_change_extreme: 1.5,
    },
    base_reversal_probability: baseProb,
    confidence: 0.3,
  };
}

async function storeAnalysis(
  supabase: any,
  asset: string,
  timeframe: string,
  analysis: any,
  candleCount: number,
  lastTimestamp: number | null
): Promise<void> {
  const record = {
    asset,
    timeframe,
    analysis_type: "full_180d",
    analysis_result: analysis,
    candles_analyzed: candleCount,
    last_candle_timestamp: lastTimestamp ? new Date(lastTimestamp).toISOString() : null,
    model_used: "gpt-4o-mini",
    created_at: new Date().toISOString(),
  };

  const { data: existing } = await supabase
    .from("ai_analysis_cache")
    .select("id")
    .eq("asset", asset)
    .eq("timeframe", timeframe)
    .eq("analysis_type", "full_180d")
    .maybeSingle();

  if (existing) {
    const { error } = await supabase
      .from("ai_analysis_cache")
      .update({
        analysis_result: analysis,
        candles_analyzed: candleCount,
        last_candle_timestamp: record.last_candle_timestamp,
        model_used: "gpt-4o-mini",
        created_at: record.created_at,
      })
      .eq("id", existing.id);
    if (error) console.error(`Update analysis error for ${asset} ${timeframe}:`, error);
  } else {
    const { error } = await supabase
      .from("ai_analysis_cache")
      .insert(record);
    if (error) console.error(`Insert analysis error for ${asset} ${timeframe}:`, error);
  }
}

async function updateStatus(
  supabase: any,
  asset: string,
  timeframe: string,
  status: string,
  progressPct: number,
  message: string,
  userId?: string
): Promise<void> {
  const { data: existing } = await supabase
    .from("ai_analysis_status")
    .select("id")
    .eq("asset", asset)
    .eq("timeframe", timeframe)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing) {
    await supabase
      .from("ai_analysis_status")
      .update({
        status,
        progress_pct: progressPct,
        message,
        completed_at: status === "completed" || status === "failed" ? new Date().toISOString() : null,
      })
      .eq("id", existing.id);
  } else {
    await supabase.from("ai_analysis_status").insert({
      asset,
      timeframe,
      status,
      progress_pct: progressPct,
      message,
      triggered_by: userId || null,
    });
  }
}
