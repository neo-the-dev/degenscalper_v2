import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, apikey, authorization",
};

const DATA_API = "https://data-api.polymarket.com";
const GAMMA_API = "https://gamma-api.polymarket.com";
const CLOB_API = "https://clob.polymarket.com";

interface Trade {
  conditionId: string;
  assetId: string;
  side: string;
  size: number;
  price: number;
  timestamp: number;
  outcomeIndex: number;
  outcome: string;
  transactionHash: string;
  title?: string;
}

interface GammaMarket {
  conditionId: string;
  title: string;
  question: string;
  endDate: string;
  closed: boolean;
  outcomePrices: number[] | string;
  winningOutcome?: string;
  category?: string;
}

interface PositionState {
  qty: number;
  avgCost: number;
}

interface AnalyzedTrade {
  tradeTimestamp: string;
  conditionId: string;
  assetId: string;
  side: string;
  sizeShares: number;
  priceUsdc: number;
  priceCents: number;
  outcomeIndex: number;
  outcomeLabel: string;
  txHash: string;
  questionTitle: string;
  category: string;
  marketEndDate: string | null;
  marketClosed: boolean | null;
  winningOutcome: string | null;
  timeLeftMin: number | null;
  directionMapped: string;
  bestBidNow: number | null;
  bestAskNow: number | null;
  priceToBeatNow: number | null;
  finalPriceWhenClosed: number | null;
  cashflowUsdc: number;
  realizedPnlCalc: number;
  runningPositionQty: number;
  runningAvgCostUsdc: number;
}

async function safeGetJson(url: string, timeout = 15000): Promise<any> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const response = await fetch(url, {
      headers: {
        "User-Agent": "wallet-analyzer/1.0",
        "Accept": "application/json"
      },
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function fetchPublicProfile(address: string): Promise<any> {
  const data = await safeGetJson(`${GAMMA_API}/public-profile?address=${address}`);
  return data || {};
}

async function fetchAllTrades(wallet: string, takerOnly = true, limit = 1000): Promise<Trade[]> {
  const allTrades: Trade[] = [];
  let offset = 0;

  while (true) {
    const params = new URLSearchParams({
      user: wallet,
      limit: String(limit),
      offset: String(offset),
      takerOnly: String(takerOnly)
    });

    const batch = await safeGetJson(`${DATA_API}/trades?${params}`, 20000);

    if (!batch || !Array.isArray(batch)) break;

    for (const t of batch) {
      allTrades.push({
        conditionId: t.conditionId || "",
        assetId: t.asset || "",
        side: (t.side || "").toUpperCase(),
        size: parseFloat(t.size || "0"),
        price: parseFloat(t.price || "0"),
        timestamp: parseInt(t.timestamp || "0"),
        outcomeIndex: parseInt(t.outcomeIndex || "0"),
        outcome: t.outcome || "",
        transactionHash: t.transactionHash || t.txHash || t.hash || "",
        title: t.title || t.marketTitle || ""
      });
    }

    if (batch.length < limit) break;
    offset += limit;
    await new Promise(r => setTimeout(r, 120));
  }

  return allTrades;
}

async function fetchClosedPositions(wallet: string): Promise<Map<string, any>> {
  const closedMap = new Map<string, any>();
  let offset = 0;
  const limit = 50;

  while (true) {
    const params = new URLSearchParams({
      user: wallet,
      limit: String(limit),
      offset: String(offset)
    });

    const batch = await safeGetJson(`${DATA_API}/closed-positions?${params}`, 25000);

    if (!batch || !Array.isArray(batch)) break;

    for (const p of batch) {
      const cid = p.conditionId;
      if (!cid) continue;
      const oi = parseInt(p.outcomeIndex || "-1");
      closedMap.set(`${cid}-${oi}`, p);
    }

    if (batch.length < limit) break;
    offset += limit;
    await new Promise(r => setTimeout(r, 120));
  }

  return closedMap;
}

async function fetchGammaMarket(conditionId: string): Promise<GammaMarket | null> {
  const data = await safeGetJson(`${GAMMA_API}/markets?condition_ids=${conditionId}&limit=5`, 20000);

  if (!data || !Array.isArray(data)) return null;

  for (const m of data) {
    if (String(m.conditionId || "").toLowerCase() === conditionId.toLowerCase()) {
      return {
        conditionId: m.conditionId,
        title: m.title || m.question || "",
        question: m.question || m.title || "",
        endDate: m.endDate || m.endDateIso || "",
        closed: !!m.closed,
        outcomePrices: m.outcomePrices || [],
        winningOutcome: m.winning_outcome || m.winningOutcome || null,
        category: (m.category || "Other").toUpperCase()
      };
    }
  }

  return null;
}

async function fetchOrderbookBest(tokenId: string): Promise<{ bestBid: number | null; bestAsk: number | null }> {
  if (!tokenId) return { bestBid: null, bestAsk: null };

  const data = await safeGetJson(`${CLOB_API}/book?token_id=${tokenId}`);

  if (!data) return { bestBid: null, bestAsk: null };

  const bids = data.bids || [];
  const asks = data.asks || [];

  const bidPrices = bids
    .filter((b: any) => b && typeof b.price !== "undefined")
    .map((b: any) => parseFloat(b.price));
  const askPrices = asks
    .filter((a: any) => a && typeof a.price !== "undefined")
    .map((a: any) => parseFloat(a.price));

  return {
    bestBid: bidPrices.length > 0 ? Math.max(...bidPrices) : null,
    bestAsk: askPrices.length > 0 ? Math.min(...askPrices) : null
  };
}

function normalizeTimestamp(tsRaw: number): Date | null {
  try {
    let ts = tsRaw;
    if (ts > 1e10) ts = ts / 1000;
    return new Date(ts * 1000);
  } catch {
    return null;
  }
}

function parseIsoDatetime(s: string | null): Date | null {
  if (!s) return null;
  try {
    return new Date(s.replace("Z", "+00:00"));
  } catch {
    return null;
  }
}

function parseOutcomePrices(meta: GammaMarket): number[] | null {
  const raw = meta.outcomePrices;
  if (!raw) return null;

  if (Array.isArray(raw)) {
    try {
      return raw.map(x => parseFloat(String(x)));
    } catch {
      return null;
    }
  }

  if (typeof raw === "string") {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return arr.map(x => parseFloat(String(x)));
      }
    } catch {
      return null;
    }
  }

  return null;
}

const UP_KEYWORDS = ["ABOVE", "OVER", "UP", "HIGHER", "EXCEED", "AT LEAST", "GREATER", ">= ", " GREATER THAN "];
const DOWN_KEYWORDS = ["BELOW", "UNDER", "DOWN", "LOWER", "LESS", "NO MORE THAN", "AT MOST", "<= ", " LESS THAN "];

function directionalMapping(question: string, outcomeIndex: number): string {
  const q = (question || "").toUpperCase();

  const upish = UP_KEYWORDS.some(k => q.includes(k));
  const downish = DOWN_KEYWORDS.some(k => q.includes(k));

  if (outcomeIndex === 0 && upish) return "UP";
  if (outcomeIndex === 1 && downish) return "DOWN";

  return outcomeIndex === 0 ? "YES/UP(?)" : "NO/DOWN(?)";
}

function computeTimeLeftMinutes(tradeDt: Date, endDt: Date | null): { value: number | null; warning: string | null } {
  if (!endDt) return { value: null, warning: null };

  const mins = (endDt.getTime() - tradeDt.getTime()) / 60000;

  if (mins < -60 * 24 * 30) {
    return { value: Math.round(mins * 10000) / 10000, warning: "END_BEFORE_TRADE (metadata mismatch?)" };
  }
  if (mins > 60 * 24 * 365 * 5) {
    return { value: Math.round(mins * 10000) / 10000, warning: "END_TOO_FAR (metadata mismatch?)" };
  }

  return { value: Math.round(mins * 10000) / 10000, warning: null };
}

function updatePositionAndCalcPnl(
  state: PositionState,
  side: string,
  qty: number,
  price: number
): { realizedPnl: number; cashflow: number } {
  const sideU = (side || "").toUpperCase();

  if (qty <= 0 || price < 0) return { realizedPnl: 0, cashflow: 0 };

  if (sideU === "BUY") {
    const newCostTotal = state.avgCost * state.qty + price * qty;
    state.qty += qty;
    state.avgCost = state.qty > 0 ? newCostTotal / state.qty : 0;
    return { realizedPnl: 0, cashflow: -(price * qty) };
  }

  if (sideU === "SELL") {
    const qtySold = Math.min(qty, state.qty);
    const realized = (price - state.avgCost) * qtySold;
    state.qty -= qtySold;
    if (state.qty <= 1e-12) {
      state.qty = 0;
      state.avgCost = 0;
    }
    return { realizedPnl: realized, cashflow: price * qty };
  }

  return { realizedPnl: 0, cashflow: 0 };
}

async function analyzeWallet(walletInput: string): Promise<{
  success: boolean;
  data?: {
    walletAddress: string;
    effectiveAddress: string;
    totalTrades: number;
    totalCashflow: number;
    totalRealizedPnlCalc: number;
    totalRealizedPnlOfficial: number | null;
    trades: AnalyzedTrade[];
    summary: {
      uniqueMarkets: number;
      closedPositions: number;
      priceToBeatCount: number;
      finalPriceCount: number;
    };
  };
  error?: string;
}> {
  try {
    const profile = await fetchPublicProfile(walletInput);
    const proxy = (profile.proxyWallet || "").trim();
    const wallet = proxy && proxy.toLowerCase() !== walletInput.toLowerCase() ? proxy : walletInput;

    const trades = await fetchAllTrades(wallet, true, 1000);

    if (trades.length === 0) {
      return {
        success: true,
        data: {
          walletAddress: walletInput,
          effectiveAddress: wallet,
          totalTrades: 0,
          totalCashflow: 0,
          totalRealizedPnlCalc: 0,
          totalRealizedPnlOfficial: null,
          trades: [],
          summary: {
            uniqueMarkets: 0,
            closedPositions: 0,
            priceToBeatCount: 0,
            finalPriceCount: 0
          }
        }
      };
    }

    const closedMap = await fetchClosedPositions(wallet);

    const conditionIds = [...new Set(trades.map(t => t.conditionId).filter(Boolean))];

    const gammaCache = new Map<string, GammaMarket | null>();
    for (const cid of conditionIds) {
      const market = await fetchGammaMarket(cid);
      gammaCache.set(cid, market);
      await new Promise(r => setTimeout(r, 60));
    }

    const posState = new Map<string, PositionState>();
    const analyzedTrades: AnalyzedTrade[] = [];

    const sortedTrades = [...trades].sort((a, b) => a.timestamp - b.timestamp);

    let priceToBeatCount = 0;
    let finalPriceCount = 0;

    for (const t of sortedTrades) {
      const cid = t.conditionId;
      if (!cid) continue;

      const meta = gammaCache.get(cid);

      const tradeDt = normalizeTimestamp(t.timestamp);
      if (!tradeDt) continue;

      const key = `${cid}-${t.outcomeIndex}`;
      if (!posState.has(key)) {
        posState.set(key, { qty: 0, avgCost: 0 });
      }
      const state = posState.get(key)!;

      const { realizedPnl, cashflow } = updatePositionAndCalcPnl(
        state,
        t.side,
        t.size,
        t.price
      );

      const official = closedMap.get(key);
      const realizedOfficial = official?.realizedPnl !== undefined ? parseFloat(official.realizedPnl) : null;

      const endDt = meta ? parseIsoDatetime(meta.endDate) : null;
      const { value: timeLeftMin } = computeTimeLeftMinutes(tradeDt, endDt);

      const direction = meta ? directionalMapping(meta.question, t.outcomeIndex) : "UNKNOWN";

      const { bestBid, bestAsk } = await fetchOrderbookBest(t.assetId);
      let priceToBeat: number | null = null;
      if (t.side === "BUY") priceToBeat = bestAsk;
      else if (t.side === "SELL") priceToBeat = bestBid;

      if (priceToBeat !== null) priceToBeatCount++;

      let finalPrice: number | null = null;
      if (meta && meta.closed) {
        const prices = parseOutcomePrices(meta);
        if (prices && t.outcomeIndex >= 0 && t.outcomeIndex < prices.length) {
          finalPrice = prices[t.outcomeIndex];
          finalPriceCount++;
        }
      }

      analyzedTrades.push({
        tradeTimestamp: tradeDt.toISOString(),
        conditionId: cid,
        assetId: t.assetId,
        side: t.side,
        sizeShares: t.size,
        priceUsdc: t.price,
        priceCents: Math.round(t.price * 100 * 10000) / 10000,
        outcomeIndex: t.outcomeIndex,
        outcomeLabel: t.outcome,
        txHash: t.transactionHash,
        questionTitle: meta?.title || t.title || "N/A",
        category: meta?.category || "OTHER",
        marketEndDate: endDt?.toISOString() || null,
        marketClosed: meta?.closed ?? null,
        winningOutcome: meta?.winningOutcome || null,
        timeLeftMin,
        directionMapped: direction,
        bestBidNow: bestBid,
        bestAskNow: bestAsk,
        priceToBeatNow: priceToBeat,
        finalPriceWhenClosed: finalPrice,
        cashflowUsdc: Math.round(cashflow * 100000000) / 100000000,
        realizedPnlCalc: Math.round(realizedPnl * 100000000) / 100000000,
        runningPositionQty: Math.round(state.qty * 100000000) / 100000000,
        runningAvgCostUsdc: Math.round(state.avgCost * 100000000) / 100000000
      });
    }

    const totalCashflow = analyzedTrades.reduce((sum, t) => sum + t.cashflowUsdc, 0);
    const totalRealizedCalc = analyzedTrades.reduce((sum, t) => sum + t.realizedPnlCalc, 0);

    const officialPnls = new Set<string>();
    let totalRealizedOfficial: number | null = null;
    for (const [key, p] of closedMap) {
      if (p.realizedPnl !== undefined && !officialPnls.has(key)) {
        officialPnls.add(key);
        if (totalRealizedOfficial === null) totalRealizedOfficial = 0;
        totalRealizedOfficial += parseFloat(p.realizedPnl);
      }
    }

    return {
      success: true,
      data: {
        walletAddress: walletInput,
        effectiveAddress: wallet,
        totalTrades: analyzedTrades.length,
        totalCashflow: Math.round(totalCashflow * 1000000) / 1000000,
        totalRealizedPnlCalc: Math.round(totalRealizedCalc * 1000000) / 1000000,
        totalRealizedPnlOfficial: totalRealizedOfficial !== null ? Math.round(totalRealizedOfficial * 1000000) / 1000000 : null,
        trades: analyzedTrades,
        summary: {
          uniqueMarkets: conditionIds.length,
          closedPositions: closedMap.size,
          priceToBeatCount,
          finalPriceCount
        }
      }
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error"
    };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Missing authorization header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const token = authHeader.replace("Bearer ", "");

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } }
    });

    const { data: { user }, error: authError } = await userClient.auth.getUser();

    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: "Invalid token", details: authError?.message }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const url = new URL(req.url);
    const action = url.searchParams.get("action");

    if (action === "check-rate-limit") {
      const { data: rateLimit } = await supabase.rpc("check_analysis_rate_limit", {
        p_user_id: user.id
      });

      return new Response(
        JSON.stringify(rateLimit || { allowed: true, seconds_remaining: 0 }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "analyze") {
      const body = await req.json();
      const walletAddress = body.wallet_address;

      if (!walletAddress || !walletAddress.startsWith("0x") || walletAddress.length < 10) {
        return new Response(
          JSON.stringify({ error: "Invalid wallet address" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const { data: rateLimit } = await supabase.rpc("check_analysis_rate_limit", {
        p_user_id: user.id
      });

      if (rateLimit && !rateLimit.allowed) {
        return new Response(
          JSON.stringify({
            error: "Rate limited",
            seconds_remaining: rateLimit.seconds_remaining
          }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const result = await analyzeWallet(walletAddress);

      if (!result.success) {
        return new Response(
          JSON.stringify({ error: result.error }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const csvLines: string[] = [];
      csvLines.push("WALLET ANALYSIS REPORT");
      csvLines.push(`Wallet Address: ${result.data!.walletAddress}`);
      csvLines.push(`Effective Address: ${result.data!.effectiveAddress}`);
      csvLines.push(`Total Trades: ${result.data!.totalTrades}`);
      csvLines.push(`Total Cashflow: $${result.data!.totalCashflow.toFixed(6)}`);
      csvLines.push(`Realized P&L (Calculated): $${result.data!.totalRealizedPnlCalc.toFixed(6)}`);
      if (result.data!.totalRealizedPnlOfficial !== null) {
        csvLines.push(`Realized P&L (Official): $${result.data!.totalRealizedPnlOfficial.toFixed(6)}`);
      }
      csvLines.push("");
      csvLines.push("TRADE DETAILS");
      csvLines.push("Timestamp,Market,Side,Direction,Size,Price(c),Cashflow,Realized PnL,Time Left(min),Price to Beat,Final Price,Category");

      for (const t of result.data!.trades) {
        csvLines.push([
          t.tradeTimestamp,
          `"${t.questionTitle.replace(/"/g, '""')}"`,
          t.side,
          t.directionMapped,
          t.sizeShares.toFixed(4),
          t.priceCents.toFixed(2),
          t.cashflowUsdc.toFixed(6),
          t.realizedPnlCalc.toFixed(6),
          t.timeLeftMin?.toFixed(2) || "N/A",
          t.priceToBeatNow !== null ? (t.priceToBeatNow * 100).toFixed(2) : "N/A",
          t.finalPriceWhenClosed !== null ? (t.finalPriceWhenClosed * 100).toFixed(2) : "N/A",
          t.category
        ].join(","));
      }

      const csvData = csvLines.join("\n");

      const wins = result.data!.trades.filter(t => t.realizedPnlCalc > 0).length;
      const losses = result.data!.trades.filter(t => t.realizedPnlCalc < 0).length;
      const winRate = (wins + losses) > 0 ? (wins / (wins + losses)) * 100 : 0;

      await supabase.from("wallet_analyses").insert({
        user_id: user.id,
        wallet_address: walletAddress,
        analysis_data: result.data,
        csv_data: csvData,
        total_trades: result.data!.totalTrades,
        total_pnl: result.data!.totalRealizedPnlCalc,
        win_rate: winRate
      });

      return new Response(
        JSON.stringify({
          success: true,
          data: result.data,
          csv: csvData
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "history") {
      const { data: analyses, error } = await supabase
        .from("wallet_analyses")
        .select("id, wallet_address, total_trades, total_pnl, win_rate, created_at")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50);

      if (error) {
        return new Response(
          JSON.stringify({ error: error.message }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ analyses: analyses || [] }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "get-csv") {
      const analysisId = url.searchParams.get("id");

      if (!analysisId) {
        return new Response(
          JSON.stringify({ error: "Missing analysis ID" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const { data, error } = await supabase
        .from("wallet_analyses")
        .select("csv_data")
        .eq("user_id", user.id)
        .eq("id", analysisId)
        .maybeSingle();

      if (error || !data) {
        return new Response(
          JSON.stringify({ error: "Analysis not found" }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ csv: data.csv_data }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ error: "Invalid action. Use: check-rate-limit, analyze, history, get-csv" }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error) {
    console.error("Wallet analyzer error:", error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
