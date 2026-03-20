import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { BalanceDisplay } from './BalanceDisplay';
import { HistoricalAnalysisStatus, MarketInfo } from './MarketInfo';
import { LiveMarketTable } from './LiveMarketTable';
import { PositionsDisplay } from './PositionsDisplay';
import { getActiveBotSession } from '../utils/botSessionService';
import { DiscordWebhookService } from '../utils/discordWebhook';
import { deriveAndStoreApiCredentials } from '../utils/polymarketAuth';
import { callAuthenticatedEdgeFunctionRaw, isAuthenticationError } from '../utils/supabaseEdge';
import { checkAIAnalysisNeeded, subscribeToAnalysisStatus, triggerHistoricalAnalysis } from '../utils/aiHistoricalService';
import { ServerBotService, type TradingBotStatus } from '../utils/serverBot';
import { MarketAnalysis } from '../utils/marketAnalysis';
import {
  getRuntimeModeLabel,
  getSimulationBalanceKeys,
  normalizeRuntimeModeConfig,
  resolveRuntimeMode,
  type ResolvedRuntimeMode,
  type RuntimeMode,
} from '../utils/runtimeMode';
import { getRuntimeModeSchemaFailureMessage, getRuntimeModeSchemaStatus, type RuntimeModeSchemaStatus } from '../utils/runtimeModeSchema';
import {
  assertRuntimeModeAccess,
  canAccessProtectedRuntimeModes,
  coerceRuntimeModeForIdentity,
} from '../utils/runtimeModeAccess';

const DASHBOARD_REFRESH_INTERVAL_MS = 1000;
const LIVE_MARKET_STALE_AFTER_MS = 1250;
const LIVE_MARKET_FRESH_PRICE_WINDOW_MS = 2500;
const SIMULATED_FEE_PERCENTAGE = 0.001;
const APPLIED_FEE_STATUSES = ['transferred', 'simulated'] as const;

function calculateModeledFee(baseAmount: number) {
  if (!Number.isFinite(baseAmount) || baseAmount <= 0) return 0;
  return Math.round(baseAmount * SIMULATED_FEE_PERCENTAGE * 1_000_000) / 1_000_000;
}

interface TradingPanelProps {
  runtimeMode?: RuntimeMode;
  title?: string;
}

interface LogLine {
  message: string;
  type: 'info' | 'error' | 'success' | 'warning';
}

function bannerTone(mode: ResolvedRuntimeMode | null) {
  if (!mode) return 'border-white/20 bg-white/5 text-white';
  if (mode.isShadow) return 'border-yellow-500/50 bg-yellow-500/10 text-yellow-300';
  if (mode.isCanary) return 'border-orange-500/50 bg-orange-500/10 text-orange-300';
  if (mode.isLive) return 'border-green-500/50 bg-green-500/10 text-green-300';
  return 'border-blue-500/50 bg-blue-500/10 text-blue-300';
}

export function TradingPanel({ runtimeMode, title = 'TRADING PANEL' }: TradingPanelProps) {
  const { user } = useAuth();
  const [isActive, setIsActive] = useState(false);
  const [config, setConfig] = useState<any>(null);
  const [positions, setPositions] = useState<any[]>([]);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [stats, setStats] = useState({ totalTrades: 0, profitLoss: 0, winRate: 0 });
  const [marketAnalyses, setMarketAnalyses] = useState<MarketAnalysis[]>([]);
  const [marketDataLastFetch, setMarketDataLastFetch] = useState(0);
  const [activeBotSessionId, setActiveBotSessionId] = useState<string | null>(null);
  const [resolvedMode, setResolvedMode] = useState<ResolvedRuntimeMode | null>(null);
  const [botStatus, setBotStatus] = useState<TradingBotStatus | null>(null);
  const [runtimeSchemaStatus, setRuntimeSchemaStatus] = useState<RuntimeModeSchemaStatus | null>(null);
  const canUseProtectedRuntimeModes = useMemo(() => canAccessProtectedRuntimeModes(user), [user]);

  const botStartTimeRef = useRef<Date | null>(null);
  const botStartBalanceRef = useRef<number | null>(null);
  const configRef = useRef<any>(null);
  const resolvedModeRef = useRef<ResolvedRuntimeMode | null>(null);
  const marketDataLastFetchRef = useRef(0);

  useEffect(() => { configRef.current = config; }, [config]);
  useEffect(() => { resolvedModeRef.current = resolvedMode; }, [resolvedMode]);
  useEffect(() => { marketDataLastFetchRef.current = marketDataLastFetch; }, [marketDataLastFetch]);

  function currentMode() {
    if (resolvedModeRef.current) {
      return resolvedModeRef.current;
    }
    const rawResolvedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
      ...(configRef.current?.config_data || {}),
      dry_run: configRef.current?.dry_run,
      runtime_mode: runtimeMode ?? configRef.current?.runtime_mode,
    }, runtimeMode ?? null), user?.id || 'runtime');
    const effectiveMode = coerceRuntimeModeForIdentity(rawResolvedMode.kind, user);
    return effectiveMode === rawResolvedMode.kind
      ? rawResolvedMode
      : resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...(configRef.current?.config_data || {}),
        dry_run: configRef.current?.dry_run,
        runtime_mode: runtimeMode ?? configRef.current?.runtime_mode,
      }, effectiveMode), user?.id || 'runtime');
  }

  function addLog(message: string, type: LogLine['type'] = 'info', modeOverride?: RuntimeMode) {
    const mode = modeOverride || resolvedModeRef.current?.kind || runtimeMode || null;
    const prefix = mode ? `[${getRuntimeModeLabel(mode).toUpperCase()}] ` : '';
    const timestamp = new Date().toLocaleTimeString();
    setLogs((prev) => [{ message: `[${timestamp}] ${prefix}${message}`, type }, ...prev.slice(0, 99)]);
  }

  function getLogColor(type: LogLine['type']) {
    if (type === 'error') return 'text-red-400';
    if (type === 'success') return 'text-green-400';
    if (type === 'warning') return 'text-yellow-400';
    return 'text-blue-400';
  }

  async function clearLiveMarketSubscription() {
    setMarketDataLastFetch(0);
    marketDataLastFetchRef.current = 0;
    const pollInterval = (window as any).__liveMarketPollInterval;
    if (pollInterval) {
      clearInterval(pollInterval);
      (window as any).__liveMarketPollInterval = null;
    }
    const refreshInterval = (window as any).__liveMarketRefreshInterval;
    if (refreshInterval) {
      clearInterval(refreshInterval);
      (window as any).__liveMarketRefreshInterval = null;
    }
    const channel = (window as any).__liveMarketChannel;
    if (channel) {
      await supabase.removeChannel(channel);
      (window as any).__liveMarketChannel = null;
    }
  }

  async function subscribeToLiveMarketData(sessionId: string) {
    await clearLiveMarketSubscription();
    let fetching = false;
    let refreshing = false;

    async function fetchAndUpdateMarkets() {
      if (fetching) return;
      fetching = true;
      try {
        const { data, error } = await supabase
          .from('live_market_data')
          .select('*')
          .eq('bot_session_id', sessionId)
          .order('polled_at', { ascending: false });
        if (error || !data?.length) return;
        const latestPolledAt = data.reduce((latest, row: any) => {
          const next = new Date(row.polled_at || 0).getTime();
          return Number.isFinite(next) && next > latest ? next : latest;
        }, 0);
        setMarketAnalyses(data.map((dbMarket: any) => ({
          marketId: dbMarket.market_id,
          conditionId: dbMarket.market_id,
          question: dbMarket.question || '',
          asset: dbMarket.asset,
          marketType: dbMarket.market_type,
          direction: dbMarket.direction as 'UP' | 'DOWN',
          slug: dbMarket.raw_data?.slug || '',
          currentPrice: (dbMarket.direction === 'UP'
            ? Number(dbMarket.up_price)
            : Number(dbMarket.down_price)) / 100,
          cryptoPrice: Number(dbMarket.crypto_price),
          targetPrice: Number(dbMarket.target_price) || Number(dbMarket.opening_price),
          timeLeft: dbMarket.time_left,
          reversalProb: Number(dbMarket.reversal_prob),
          percentChange: Number(dbMarket.percent_diff),
          timeFactor: 1,
          changeFactor: 1,
          upPrice: Number(dbMarket.up_price),
          downPrice: Number(dbMarket.down_price),
          upBestBid: Number(dbMarket.raw_data?.upBestBid ?? dbMarket.raw_data?.bestBid ?? 0) * 100,
          upBestAsk: Number(dbMarket.raw_data?.upBestAsk ?? dbMarket.raw_data?.bestAsk ?? 0) * 100,
          downBestBid: Number(
            dbMarket.raw_data?.downBestBid ??
            (Number(dbMarket.raw_data?.upBestAsk ?? dbMarket.raw_data?.bestAsk ?? 0) > 0
              ? (1 - Number(dbMarket.raw_data?.upBestAsk ?? dbMarket.raw_data?.bestAsk ?? 0))
              : 0)
          ) * 100,
          downBestAsk: Number(
            dbMarket.raw_data?.downBestAsk ??
            (Number(dbMarket.raw_data?.upBestBid ?? dbMarket.raw_data?.bestBid ?? 0) > 0
              ? (1 - Number(dbMarket.raw_data?.upBestBid ?? dbMarket.raw_data?.bestBid ?? 0))
              : 0)
          ) * 100,
          buySignal: dbMarket.buy_signal,
          sellSignal: dbMarket.sell_signal,
          buyTriggerName: '',
          sellTriggerName: '',
          priceAboveTarget: Number(dbMarket.percent_diff) > 0,
          priceBelowTarget: Number(dbMarket.percent_diff) < 0,
          outcome: null,
          aiAnalysisSummary: dbMarket.ai_analysis_summary || null,
          lastUpdate: new Date(dbMarket.polled_at).getTime(),
          quartile: dbMarket.quartile || 1,
          volume: Number(dbMarket.volume) || 0,
        })));
        setMarketDataLastFetch(latestPolledAt || Date.now());
        await loadPositions();
      } finally {
        fetching = false;
      }
    }

    async function refreshMarkets() {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      try {
        await callAuthenticatedEdgeFunctionRaw<Record<string, unknown>>({
          functionName: 'live-market-worker',
          body: {},
          throwOnError: true,
        });
        await fetchAndUpdateMarkets();
      } catch (error) {
        if (!isAuthenticationError(error)) {
          console.warn('[TradingPanel] Live market refresh rescue failed', error);
        }
      } finally {
        refreshing = false;
      }
    }

    await fetchAndUpdateMarkets();
    (window as any).__liveMarketPollInterval = setInterval(fetchAndUpdateMarkets, DASHBOARD_REFRESH_INTERVAL_MS);
    (window as any).__liveMarketRefreshInterval = setInterval(() => {
      const ageMs = Date.now() - marketDataLastFetchRef.current;
      if (!marketDataLastFetchRef.current || ageMs >= LIVE_MARKET_STALE_AFTER_MS) {
        void refreshMarkets();
      }
    }, DASHBOARD_REFRESH_INTERVAL_MS);
    (window as any).__liveMarketChannel = supabase
      .channel(`live-markets-${sessionId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'live_market_data', filter: `bot_session_id=eq.${sessionId}` },
        fetchAndUpdateMarkets,
      )
      .subscribe();
  }

  async function restoreBotSession() {
    if (!user) return;
    try {
      const activeSession = await getActiveBotSession(user.id, runtimeMode ?? resolvedModeRef.current?.kind ?? undefined);
      if (!activeSession) {
        setActiveBotSessionId(null);
        setMarketAnalyses([]);
        await clearLiveMarketSubscription();
        return;
      }
      setActiveBotSessionId(activeSession.id);
      botStartTimeRef.current = activeSession.started_at ? new Date(activeSession.started_at) : botStartTimeRef.current;
      botStartBalanceRef.current = typeof activeSession.config_snapshot?.runtime_meta?.starting_balance === 'number'
        ? activeSession.config_snapshot.runtime_meta.starting_balance
        : null;
      await subscribeToLiveMarketData(activeSession.id);
      addLog('Market data session active', 'success', activeSession.runtime_mode);
    } catch (error) {
      console.error('Failed to restore bot session:', error);
    }
  }

  async function loadConfig() {
    if (!user) return;
    try {
      const { data } = await supabase.from('trading_configs').select('*').eq('user_id', user.id).maybeSingle();
      configRef.current = data;
      setConfig(data);
      const rawMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...(data?.config_data || {}),
        dry_run: data?.dry_run,
        runtime_mode: runtimeMode ?? data?.runtime_mode,
      }, runtimeMode ?? null), user.id);
      const effectiveMode = coerceRuntimeModeForIdentity(rawMode.kind, user);
      const nextMode = effectiveMode === rawMode.kind
        ? rawMode
        : resolveRuntimeMode(normalizeRuntimeModeConfig({
          ...(data?.config_data || {}),
          dry_run: data?.dry_run,
          runtime_mode: runtimeMode ?? data?.runtime_mode,
        }, effectiveMode), user.id);
      setResolvedMode(nextMode);
      await Promise.all([loadPositions(nextMode.kind), loadStats(nextMode.kind), loadLogs(nextMode.kind)]);
    } catch (error: any) {
      addLog(error?.message || 'Failed to load configuration', 'error', runtimeMode);
    }
  }

  async function checkBotStatus() {
    if (!user) return;
    const status = await ServerBotService.getBotStatus(user.id, runtimeMode ?? resolvedModeRef.current?.kind ?? undefined);
    setIsActive(status.isActive);
    setBotStatus(status);
  }

  async function loadPositions(mode?: RuntimeMode) {
    if (!user) return;
    const activeMode = mode ?? runtimeMode ?? resolvedModeRef.current?.kind ?? 'dry_run';
    const { data } = await supabase
      .from('positions')
      .select('*')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('created_at', { ascending: false });
    const filteredPositions = (data || []).filter((position: any) => {
      const positionMode = position.runtime_mode || (position.is_dry_run ? 'dry_run' : 'live');
      return positionMode === activeMode;
    });
    const positionIds = filteredPositions
      .map((position: any) => position?.id)
      .filter((positionId: string | null | undefined) => typeof positionId === 'string' && positionId.length > 0);

    const { data: buyFees } = positionIds.length > 0
      ? await supabase
          .from('trading_fees')
          .select('position_id, fee_amount, status')
          .eq('user_id', user.id)
          .eq('fee_type', 'buy')
          .in('status', [...APPLIED_FEE_STATUSES])
          .in('position_id', positionIds)
      : { data: [] as any[] };

    const buyFeeByPosition = new Map<string, number>();
    for (const fee of buyFees || []) {
      const positionId = String(fee.position_id || '');
      if (!positionId) continue;
      buyFeeByPosition.set(positionId, (buyFeeByPosition.get(positionId) || 0) + Number(fee.fee_amount || 0));
    }

    setPositions(filteredPositions.map((position: any) => ({
      ...position,
      applied_buy_fee: buyFeeByPosition.get(String(position.id || '')) || 0,
    })));
  }

  async function loadLogs(mode?: RuntimeMode) {
    if (!user) return;
    const activeMode = mode ?? runtimeMode ?? resolvedModeRef.current?.kind ?? null;
    const { data } = await supabase
      .from('bot_logs')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(100);
    const filteredLogs = (data || []).filter((log: any) => {
      if (!activeMode) return true;
      const logMode = log.runtime_mode || 'dry_run';
      return logMode === activeMode;
    });
    setLogs(filteredLogs.map((log) => ({ message: log.message, type: log.log_type as LogLine['type'] })));
  }

  async function loadStats(mode?: RuntimeMode) {
    if (!user) return;
    const activeMode = mode ?? runtimeMode ?? resolvedModeRef.current?.kind ?? 'dry_run';
    const [{ data: trades }, { data: claimFees }] = await Promise.all([
      supabase.from('trades').select('*').eq('user_id', user.id),
      supabase
        .from('trading_fees')
        .select('fee_amount, fee_type, status, runtime_mode')
        .eq('user_id', user.id)
        .eq('fee_type', 'claim')
        .eq('status', 'transferred'),
    ]);
    const closedTrades = (trades || []).filter((trade: any) => {
      const tradeMode = trade.runtime_mode || (trade.is_dry_run ? 'dry_run' : 'live');
      return tradeMode === activeMode && (trade.side === 'SELL' || trade.side === 'SETTLE');
    });
    const totalTrades = closedTrades.length;
    const claimFeeTotal = (claimFees || []).reduce((sum: number, fee: any) => {
      const feeMode = fee.runtime_mode || 'live';
      return feeMode === activeMode ? sum + Number(fee.fee_amount || 0) : sum;
    }, 0);
    const profitLoss = closedTrades.reduce((sum: number, trade: any) => sum + Number(trade.profit_loss || 0), 0) - claimFeeTotal;
    const wins = closedTrades.filter((trade: any) => Number(trade.profit_loss || 0) > 0).length;
    setStats({ totalTrades, profitLoss, winRate: totalTrades > 0 ? (wins / totalTrades) * 100 : 0 });
  }

  async function handleManualSell(position: any) {
    if (!user) return;
    try {
      const mode = currentMode();
      assertRuntimeModeAccess(mode.kind, user);
      const schemaStatus = runtimeSchemaStatus || await getRuntimeModeSchemaStatus();
      setRuntimeSchemaStatus(schemaStatus);
      if (!mode.isSimulation) {
        addLog('Manual sell is only available for simulated runtimes.', 'warning', mode.kind);
        return;
      }
      const { data: dbPositions } = await supabase
        .from('positions')
        .select('*')
        .eq('user_id', user.id)
        .eq('is_active', true);
      const dbPosition = (dbPositions || []).find((candidate: any) => {
        const candidateMode = candidate.runtime_mode || (candidate.is_dry_run ? 'dry_run' : 'live');
        if (candidateMode !== mode.kind) return false;
        if (position.id) return candidate.id === position.id;
        return candidate.asset === position.asset
          && candidate.market_type === position.marketType
          && candidate.market_id === position.marketId;
      });
      if (!dbPosition) {
        addLog(`Position not found for ${position.asset} ${position.marketType}`, 'error', mode.kind);
        return;
      }
      const currentPrice = Number(position.currentPrice);
      const matchingMarket = marketAnalyses.find((market) =>
        market.asset.toUpperCase() === dbPosition.asset.toUpperCase()
        && market.marketType.toLowerCase() === dbPosition.market_type.toLowerCase()
        && market.marketId === dbPosition.market_id,
      );
      const entryValue = (Number(dbPosition.entry_price) / 100) * Number(dbPosition.quantity);
      const exitValue = (currentPrice / 100) * Number(dbPosition.quantity);
      const buyFee = Number(position.appliedBuyFee || position.applied_buy_fee || 0);
      const sellFee = calculateModeledFee(exitValue);
      const profitLoss = exitValue - entryValue - buyFee - sellFee;
      const profitPct = entryValue > 0 ? (profitLoss / entryValue) * 100 : 0;
      await supabase.from('positions').update({
        is_active: false,
        exit_price: currentPrice,
        profit_loss: profitLoss,
        closed_at: new Date().toISOString(),
        won: profitLoss > 0,
        exit_asset_price: matchingMarket?.cryptoPrice ?? null,
        exit_reversal_prob: matchingMarket?.reversalProb ?? null,
      }).eq('id', dbPosition.id);
      const { data: insertedTrade, error: insertTradeError } = await supabase.from('trades').insert({
        user_id: user.id,
        market_id: dbPosition.market_id,
        position_id: dbPosition.id,
        asset: dbPosition.asset,
        market_type: dbPosition.market_type,
        direction: dbPosition.direction,
        side: 'SELL',
        price: currentPrice,
        quantity: dbPosition.quantity,
        profit_loss: profitLoss,
        status: 'FILLED',
        is_dry_run: true,
        ...(schemaStatus.supported ? { runtime_mode: mode.kind } : {}),
        order_id: `${mode.kind}_manual_${Date.now()}`,
        reversal_prob: matchingMarket?.reversalProb ?? null,
        fee_paid: buyFee + sellFee,
      }).select('id').single();
      if (insertTradeError) {
        throw insertTradeError;
      }
      const { error: insertFeeError } = await supabase.from('trading_fees').insert({
        user_id: user.id,
        trade_id: insertedTrade?.id || null,
        position_id: dbPosition.id,
        fee_type: 'sell',
        fee_amount: sellFee,
        fee_percentage: SIMULATED_FEE_PERCENTAGE,
        base_amount: exitValue,
        is_dry_run: true,
        ...(schemaStatus.supported ? { runtime_mode: mode.kind } : {}),
        status: 'simulated',
      });
      if (insertFeeError) {
        throw insertFeeError;
      }
      const { data: configData } = await supabase.from('trading_configs').select('config_data').eq('user_id', user.id).maybeSingle();
      const balanceKeys = getSimulationBalanceKeys(mode.kind);
      const initialBalance = Number(configData?.config_data?.mode?.[balanceKeys.initial] ?? 1000);
      const currentBalance = Number(configData?.config_data?.mode?.[balanceKeys.current] ?? initialBalance);
      await supabase.from('trading_configs').update({
        config_data: {
          ...configData?.config_data,
          mode: {
            ...configData?.config_data?.mode,
            [balanceKeys.current]: currentBalance + exitValue - sellFee,
          },
        },
      }).eq('user_id', user.id);
      const plPrefix = profitLoss >= 0 ? '+' : '';
      await supabase.from('bot_logs').insert({
        user_id: user.id,
        ...(schemaStatus.supported ? { runtime_mode: mode.kind } : {}),
        log_type: profitLoss >= 0 ? 'success' : 'warning',
        message: `[${mode.label.toUpperCase()}] MANUAL SELL ${dbPosition.asset} ${dbPosition.direction} @ ${currentPrice.toFixed(1)}c | P/L: ${plPrefix}$${profitLoss.toFixed(2)} (${plPrefix}${profitPct.toFixed(1)}%) | Fee: $${sellFee.toFixed(4)}`,
      });
      addLog(`Sold ${dbPosition.asset} ${dbPosition.direction} | P/L: ${plPrefix}$${profitLoss.toFixed(2)} | Fee: $${sellFee.toFixed(4)}`, profitLoss >= 0 ? 'success' : 'warning', mode.kind);
      await Promise.all([loadPositions(mode.kind), loadStats(mode.kind), loadLogs(mode.kind)]);
    } catch (error: any) {
      addLog(`Failed to sell position: ${error?.message || error}`, 'error');
    }
  }

  async function toggleTrading() {
    if (!user || !configRef.current) return;
    try {
      const mode = currentMode();
      const schemaStatus = runtimeSchemaStatus || await getRuntimeModeSchemaStatus();
      setRuntimeSchemaStatus(schemaStatus);

      if (!schemaStatus.supported && (mode.isShadow || mode.isCanary)) {
        addLog(getRuntimeModeSchemaFailureMessage(schemaStatus.detail), 'error', mode.kind);
        return;
      }

      if (isActive) {
        const endTime = new Date();
        const activeSession = await getActiveBotSession(user.id, mode.kind);
        const startTime = botStartTimeRef.current || (activeSession?.started_at ? new Date(activeSession.started_at) : null) || new Date();
        const sessionStartBalance = botStartBalanceRef.current
          ?? (typeof activeSession?.config_snapshot?.runtime_meta?.starting_balance === 'number'
            ? activeSession.config_snapshot.runtime_meta.starting_balance
            : null);
        const { data: closedTrades } = await supabase
          .from('trades')
          .select('*')
          .eq('user_id', user.id)
          .gte('created_at', startTime.toISOString())
          .lte('created_at', endTime.toISOString());
        const matchingClosedTrades = (closedTrades || []).filter((trade: any) => {
          const tradeMode = trade.runtime_mode || (trade.is_dry_run ? 'dry_run' : 'live');
          return tradeMode === mode.kind && ['SELL', 'SETTLE'].includes(trade.side);
        });
        const realizedSessionPL = matchingClosedTrades.reduce((sum, trade) => sum + Number(trade.profit_loss || 0), 0);
        const { data: sessionClaimFees } = await supabase
          .from('trading_fees')
          .select('fee_amount, runtime_mode')
          .eq('user_id', user.id)
          .eq('fee_type', 'claim')
          .eq('status', 'transferred')
          .gte('created_at', startTime.toISOString())
          .lte('created_at', endTime.toISOString());
        const sessionClaimFeeTotal = (sessionClaimFees || []).reduce((sum, fee: any) => {
          const feeMode = fee.runtime_mode || 'live';
          return feeMode === mode.kind ? sum + Number(fee.fee_amount || 0) : sum;
        }, 0);
        const sessionTrades = matchingClosedTrades.length;
        const profitableTrades = matchingClosedTrades.filter((trade) => Number(trade.profit_loss || 0) > 0).length;
        const losingTrades = sessionTrades - profitableTrades;
        const winRate = sessionTrades > 0 ? (profitableTrades / sessionTrades) * 100 : 0;
        let sessionPL = realizedSessionPL - sessionClaimFeeTotal;
        if (mode.isSimulation && sessionStartBalance !== null) {
          const { data: configData } = await supabase.from('trading_configs').select('config_data').eq('user_id', user.id).maybeSingle();
          const balanceKeys = getSimulationBalanceKeys(mode.kind);
          const currentBalance = Number(
            configData?.config_data?.mode?.[balanceKeys.current]
            ?? configData?.config_data?.mode?.[balanceKeys.initial]
            ?? sessionStartBalance,
          );
          const activePositionValue = displayedPositions.reduce((sum, openPosition) => sum + ((openPosition.currentPrice / 100) * openPosition.quantity), 0);
          sessionPL = (Number.isFinite(currentBalance) ? currentBalance : 0) + activePositionValue - sessionStartBalance;
        } else if (sessionStartBalance === null) {
          sessionPL = realizedSessionPL + totalUnrealizedPnL;
        }
        const profitLossPercent = sessionStartBalance && sessionStartBalance > 0 ? (sessionPL / sessionStartBalance) * 100 : null;
        const result = await ServerBotService.stopBot(user.id, mode.kind);
        if (!result.success) {
          addLog(`Failed to stop bot: ${result.message}`, 'error', mode.kind);
          return;
        }
        setIsActive(false);
        setBotStatus((prev) => prev ? { ...prev, isActive: false, sessionId: null } : prev);
        setActiveBotSessionId(null);
        botStartTimeRef.current = null;
        botStartBalanceRef.current = null;
        setMarketAnalyses([]);
        await clearLiveMarketSubscription();
        addLog('Bot stopped successfully', 'info', mode.kind);
        if (mode.allowsLiveSideEffects) {
          await DiscordWebhookService.sendBotStopped({
            profitLoss: sessionPL,
            profitLossPercent,
            totalTrades: sessionTrades,
            profitableTrades,
            losingTrades,
            winRate,
            startTime: startTime.toLocaleTimeString(),
            endTime: endTime.toLocaleTimeString(),
            tradingMode: `${mode.label} Mode`,
          });
        }
        await loadConfig();
        return;
      }

      if (mode.allowsLiveSideEffects) {
        addLog('Preparing Polymarket API credentials...', 'info', mode.kind);
        const credsOk = await deriveAndStoreApiCredentials(user.id);
        if (!credsOk) {
          addLog('Live trading is not ready. Connect the generated wallet on Polymarket, click Enable Trading, and confirm the operator-managed gateway is online before starting.', 'error', mode.kind);
          return;
        }
        addLog('Polymarket API credentials ready', 'success', mode.kind);
      }

      addLog('Starting bot and server-side market polling...', 'info', mode.kind);
      const result = await ServerBotService.startBot(user.id, mode.kind);
      if (!result.success) {
        addLog(`Failed to start bot: ${result.message}`, 'error', mode.kind);
        const latestStatus = await ServerBotService.getBotStatus(user.id, mode.kind);
        setIsActive(latestStatus.isActive);
        setBotStatus(latestStatus);
        if (latestStatus.isActive) await restoreBotSession();
        return;
      }

      setIsActive(true);
      addLog(`Bot session created: ${result.session_id}`, 'success', mode.kind);
      const { data: configData } = await supabase.from('trading_configs').select('*').eq('user_id', user.id).maybeSingle();
      configRef.current = configData;
      setConfig(configData);
      const startedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...(configData?.config_data || {}),
        dry_run: configData?.dry_run,
        runtime_mode: mode.kind,
      }, mode.kind), user.id);
      setResolvedMode(startedMode);
      const startedSession = await getActiveBotSession(user.id, mode.kind);
      setActiveBotSessionId(startedSession?.id || result.session_id || null);
      botStartTimeRef.current = startedSession?.started_at ? new Date(startedSession.started_at) : new Date();
      if (typeof startedSession?.config_snapshot?.runtime_meta?.starting_balance === 'number') {
        botStartBalanceRef.current = startedSession.config_snapshot.runtime_meta.starting_balance;
      } else if (startedMode.isSimulation) {
        const balanceKeys = getSimulationBalanceKeys(startedMode.kind);
        botStartBalanceRef.current = Number(configData?.config_data?.mode?.[balanceKeys.current] ?? configData?.config_data?.mode?.[balanceKeys.initial] ?? 1000);
      } else {
        botStartBalanceRef.current = null;
      }
      if (startedSession?.id) {
        await subscribeToLiveMarketData(startedSession.id);
        addLog('Real-time subscription active', 'success', mode.kind);
      } else {
        addLog('Bot started, but no bot session ID was returned for live-market subscription.', 'warning', mode.kind);
      }
      if (mode.allowsLiveSideEffects) {
        await DiscordWebhookService.sendBotStarted();
      }
      const analysisCheck = await checkAIAnalysisNeeded();
      if (analysisCheck.needed) {
        addLog(`AI Historical Analysis starting for: ${analysisCheck.assets.join(', ')}`, 'info', mode.kind);
        const unsubscribe = subscribeToAnalysisStatus((statuses) => {
          const allDone = statuses.length > 0 && statuses.every((status) => status.status === 'completed' || status.status === 'failed');
          if (allDone) {
            addLog('AI Historical Analysis complete', 'success', mode.kind);
            unsubscribe();
          }
        });
        await triggerHistoricalAnalysis(user.id);
      } else {
        addLog('AI Historical Analysis data up to date', 'success', mode.kind);
      }
      await loadConfig();
      await checkBotStatus();
    } catch (error: any) {
      const mode = resolvedModeRef.current?.kind || runtimeMode;
      addLog(`Failed to start bot: ${error?.message || error}`, 'error', mode);
      const latestStatus = user ? await ServerBotService.getBotStatus(user.id, mode) : null;
      if (latestStatus) {
        setIsActive(latestStatus.isActive);
        setBotStatus(latestStatus);
        if (latestStatus.isActive) await restoreBotSession();
      }
    }
  }

  /* eslint-disable react-hooks/exhaustive-deps */
  useEffect(() => {
    if (!user) return;
    void getRuntimeModeSchemaStatus().then(setRuntimeSchemaStatus);
    void loadConfig();
    void checkBotStatus();
    void restoreBotSession();
    const dataInterval = setInterval(() => {
      const mode = resolvedModeRef.current?.kind || runtimeMode || undefined;
      void loadPositions(mode);
      void loadStats(mode);
      void checkBotStatus();
    }, DASHBOARD_REFRESH_INTERVAL_MS);
    const logChannel = supabase
      .channel(`bot-logs-${user.id}-${runtimeMode || 'resolved'}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bot_logs', filter: `user_id=eq.${user.id}` },
        (payload) => {
          const newLog = payload.new as any;
          const mode = resolvedModeRef.current?.kind || runtimeMode || null;
          if (!newLog?.message || (mode && newLog.runtime_mode && newLog.runtime_mode !== mode)) return;
          void loadLogs(mode || undefined);
        },
      )
      .subscribe();
    const positionsChannel = supabase
      .channel(`positions-${user.id}-${runtimeMode || 'resolved'}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'positions', filter: `user_id=eq.${user.id}` },
        () => { void loadPositions(resolvedModeRef.current?.kind || runtimeMode || undefined); },
      )
      .subscribe();
    const tradesChannel = supabase
      .channel(`trades-${user.id}-${runtimeMode || 'resolved'}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trades', filter: `user_id=eq.${user.id}` },
        () => { void loadStats(resolvedModeRef.current?.kind || runtimeMode || undefined); },
      )
      .subscribe();
    const unsubscribe = ServerBotService.subscribeToBotStatus(user.id, (status) => {
      setIsActive(status.isActive);
      setBotStatus(status);
    }, runtimeMode);
    return () => {
      clearInterval(dataInterval);
      supabase.removeChannel(logChannel);
      supabase.removeChannel(positionsChannel);
      supabase.removeChannel(tradesChannel);
      unsubscribe();
      void clearLiveMarketSubscription();
    };
  }, [runtimeMode, user]);

  useEffect(() => {
    if (!botStatus) return;
    if (!botStatus.isActive) {
      setActiveBotSessionId(null);
      setMarketAnalyses([]);
      void clearLiveMarketSubscription();
      return;
    }
    if (botStatus.sessionId && botStatus.sessionId !== activeBotSessionId) {
      void restoreBotSession();
    }
  }, [activeBotSessionId, botStatus, user]);
  /* eslint-enable react-hooks/exhaustive-deps */

  const displayedPositions = useMemo(() => positions.map((position) => {
    const matchingMarket = marketAnalyses.find((market) =>
      (position.market_id && market.marketId === position.market_id)
      || (
        market.asset.toUpperCase() === position.asset.toUpperCase()
        && market.marketType.toLowerCase() === position.market_type.toLowerCase()
      ),
    );
    let effectiveCurrentPrice = position.current_price || position.entry_price;
    if (matchingMarket) {
      const targetPrice = matchingMarket.targetPrice ?? matchingMarket.cryptoPrice;
      const snapshotAgeMs = matchingMarket.lastUpdate ? Math.max(0, Date.now() - matchingMarket.lastUpdate) : Number.POSITIVE_INFINITY;
      if (snapshotAgeMs <= LIVE_MARKET_FRESH_PRICE_WINDOW_MS) {
        if (matchingMarket.timeLeft <= 0) {
          const won = (position.direction === 'UP' && matchingMarket.cryptoPrice > targetPrice)
            || (position.direction === 'DOWN' && matchingMarket.cryptoPrice < targetPrice);
          effectiveCurrentPrice = won ? 100 : 0;
        } else {
          effectiveCurrentPrice = position.direction === 'UP' ? matchingMarket.upPrice : matchingMarket.downPrice;
        }
      }
    }
    return {
      id: position.id,
      marketId: position.market_id || position.id,
      asset: position.asset,
      marketType: position.market_type,
      direction: position.direction,
      quantity: position.quantity,
      entryPrice: position.entry_price,
      currentPrice: effectiveCurrentPrice,
      appliedBuyFee: Number(position.applied_buy_fee || 0),
      unrealizedPnL: ((effectiveCurrentPrice - position.entry_price) / 100) * position.quantity - Number(position.applied_buy_fee || 0),
      timeLeft: matchingMarket?.timeLeft ?? 0,
    };
  }), [marketAnalyses, positions]);

  const totalUnrealizedPnL = useMemo(() => displayedPositions.reduce((sum, position) => sum + position.unrealizedPnL, 0), [displayedPositions]);
  const displayedTotalPnL = useMemo(() => stats.profitLoss + totalUnrealizedPnL, [stats.profitLoss, totalUnrealizedPnL]);
  const tradeSizeDisplay = useMemo(() => {
    if (!config?.config_data) return 10;
    if (resolvedMode?.isDryRun) return Math.max(10, config.config_data?.trading?.dry_trade_size || config.config_data?.execution?.trade_size || 10);
    return Math.max(10, config.config_data?.execution?.trade_size || 10);
  }, [config, resolvedMode]);
  const runtimeObservability = resolvedMode || (botStatus?.runtimeMode ? {
    kind: botStatus.runtimeMode,
    label: botStatus.runtimeLabel || getRuntimeModeLabel(botStatus.runtimeMode),
    persistenceNamespace: botStatus.runtimeNamespace || `${user?.id || 'runtime'}:${botStatus.runtimeMode}`,
    statusKey: botStatus.runtimeStatusKey || null,
    lockKey: botStatus.runtimeLockKey || null,
  } : null);
  const runtimeSummary = useMemo(() => {
    if (!resolvedMode) return 'The dashboard will resolve the active runtime after your config loads.';
    if (resolvedMode.isShadow) return 'Shadow mode runs production reads and the normal decision pipeline, but blocks live order, cancel, modify, claim, and webhook side effects.';
    if (resolvedMode.isCanary) return 'Canary mode uses the live engine, but every order is gated by the configured allowlists and exposure caps before submission.';
    if (resolvedMode.isLive) return 'Live mode executes the unrestricted production engine with real wallet balances and live order submission.';
    return 'Dry run mode stays fully simulated and keeps its own runtime state, balances, positions, and logs.';
  }, [resolvedMode]);

  return (
    <div className="p-4 md:p-8 space-y-6">
      {runtimeSchemaStatus && !runtimeSchemaStatus.supported && (
        <div className="border border-yellow-500/50 bg-yellow-500/10 p-4">
          <p className="font-mono text-xs text-yellow-300">
            {getRuntimeModeSchemaFailureMessage(runtimeSchemaStatus.detail)}
          </p>
        </div>
      )}

      {isActive && (
        <div className={`border p-4 ${bannerTone(resolvedMode)}`}>
          <div className="flex items-start gap-3">
            <div className="mt-1 h-2 w-2 rounded-full bg-current animate-pulse" />
            <div className="flex-1">
              <h4 className="mb-2 font-mono text-sm font-bold">{resolvedMode?.label.toUpperCase() || 'RUNTIME'} BOT ACTIVE</h4>
              <p className="text-xs font-mono text-white/70">
                Market polling and execution decisions are running server-side. You can close this tab without stopping this runtime.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl md:text-2xl font-mono">{title}</h2>
            {resolvedMode && (
              <span className={`border px-2 py-1 text-xs font-mono ${
                resolvedMode.isSimulation
                  ? 'border-yellow-500/50 bg-yellow-500/10 text-yellow-300'
                  : resolvedMode.isCanary
                    ? 'border-orange-500/50 bg-orange-500/10 text-orange-300'
                    : 'border-green-500/50 bg-green-500/10 text-green-300'
              }`}>
                {resolvedMode.label.toUpperCase()}
              </span>
            )}
          </div>
          {isActive && (
            <div className="mt-2 flex items-center gap-2">
              <div className="h-2 w-2 rounded-full bg-green-400 animate-pulse" />
              <span className="text-xs font-mono text-green-400">BOT ACTIVE</span>
            </div>
          )}
        </div>

        <button
          onClick={toggleTrading}
          className={`w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-3 font-mono text-sm ${
            isActive ? 'bg-red-500 hover:bg-red-600 text-white' : 'bg-green-500 hover:bg-green-600 text-white'
          }`}
        >
          {isActive ? <><Square className="h-4 w-4" />STOP TRADING</> : <><Play className="h-4 w-4" />START TRADING</>}
        </button>
      </div>

      <div className={`grid grid-cols-1 gap-4 ${canUseProtectedRuntimeModes ? 'lg:grid-cols-4' : 'lg:grid-cols-2'}`}>
        <div className="border border-white/20 p-4">
          <p className="mb-1 text-xs font-mono text-white/50">Runtime Namespace</p>
          <p className="font-mono text-sm break-all">{runtimeObservability?.persistenceNamespace || 'Pending'}</p>
        </div>
        <div className="border border-white/20 p-4">
          <p className="mb-1 text-xs font-mono text-white/50">Active Session</p>
          <p className="font-mono text-sm break-all">{activeBotSessionId || botStatus?.sessionId || 'None'}</p>
        </div>
        {canUseProtectedRuntimeModes && (
          <div className="border border-white/20 p-4">
            <p className="mb-1 text-xs font-mono text-white/50">Shadow Skips</p>
            <p className="font-mono text-2xl text-yellow-300">{botStatus?.shadowSkipCount || 0}</p>
          </div>
        )}
        {canUseProtectedRuntimeModes && (
          <div className="border border-white/20 p-4">
            <p className="mb-1 text-xs font-mono text-white/50">Canary Rejections</p>
            <p className="font-mono text-2xl text-orange-300">{botStatus?.canaryRejectionCount || 0}</p>
          </div>
        )}
      </div>

      <BalanceDisplay runtimeMode={resolvedMode?.kind ?? runtimeMode} />
      <MarketInfo runtimeMode={resolvedMode?.kind ?? runtimeMode} />

      <PositionsDisplay
        positions={displayedPositions}
        totalPnL={displayedTotalPnL}
        winRate={stats.winRate}
        totalTrades={stats.totalTrades}
        isSimulation={resolvedMode?.isSimulation ?? false}
        runtimeLabel={resolvedMode?.label || 'Dry Run'}
        tradeSize={tradeSizeDisplay}
        onManualSell={resolvedMode?.isSimulation ? handleManualSell : undefined}
      />

      <div className="border border-white/20">
        <div className="border-b border-white/20 bg-white/5 px-4 py-3">
          <h3 className="font-mono text-sm text-white/70">LIVE MARKET ANALYSIS</h3>
        </div>
        <LiveMarketTable markets={marketAnalyses.filter((market) => market.timeLeft > 0)} config={config?.config_data} />
      </div>

      <HistoricalAnalysisStatus />

      <div className="border border-white/20">
        <div className="border-b border-white/20 bg-white/5 px-6 py-3">
          <h3 className="font-mono text-sm">{resolvedMode ? `${resolvedMode.label.toUpperCase()} LOG` : 'LIVE LOG'}</h3>
        </div>
        <div className="h-64 overflow-auto bg-black p-6 font-mono text-xs">
          {logs.length === 0 ? (
            <p className="text-white/50">AWAITING ACTIVITY...</p>
          ) : (
            logs.map((log, index) => (
              <div key={`${log.message}-${index}`} className={`${getLogColor(log.type)} mb-1`}>{log.message}</div>
            ))
          )}
        </div>
      </div>

      <div className={`border p-4 ${bannerTone(resolvedMode)}`}>
        <p className="font-mono text-sm">{runtimeSummary}</p>
        {runtimeObservability?.statusKey && runtimeObservability?.lockKey && (
          <p className="mt-2 break-all font-mono text-[11px] text-white/60">
            Status: {runtimeObservability.statusKey} | Lock: {runtimeObservability.lockKey}
          </p>
        )}
      </div>
    </div>
  );
}
