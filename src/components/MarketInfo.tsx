import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { getRuntimeModeLabel, normalizeRuntimeModeConfig, resolveRuntimeMode, type RuntimeMode } from '../utils/runtimeMode';
import { coerceRuntimeModeForIdentity } from '../utils/runtimeModeAccess';
import { Clock, TrendingUp, Coins, Activity } from 'lucide-react';

interface NextCycle {
  asset: string;
  marketType: string;
  startsIn: number;
  duration: number;
  overlapTime: number;
  slug: string;
}

interface MarketInfoProps {
  runtimeMode?: RuntimeMode;
}

export function MarketInfo({ runtimeMode }: MarketInfoProps) {
  const { user } = useAuth();
  const [config, setConfig] = useState<any>(null);
  const [nextCycles, setNextCycles] = useState<NextCycle[]>([]);
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [resolvedMode, setResolvedMode] = useState<ReturnType<typeof resolveRuntimeMode> | null>(null);

  const loadConfig = useCallback(async () => {
    if (!user) return;

    const { data } = await supabase
      .from('trading_configs')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!data?.config_data) return;

    setConfig(data.config_data);
    const rawResolvedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
      ...(data.config_data || {}),
      dry_run: data.dry_run,
      runtime_mode: runtimeMode ?? data.runtime_mode,
    }), user.id);
    const effectiveMode = coerceRuntimeModeForIdentity(rawResolvedMode.kind, user);
    setResolvedMode(
      effectiveMode === rawResolvedMode.kind
        ? rawResolvedMode
        : resolveRuntimeMode(normalizeRuntimeModeConfig({
          ...(data.config_data || {}),
          dry_run: data.dry_run,
          runtime_mode: runtimeMode ?? data.runtime_mode,
        }, effectiveMode), user.id),
    );
  }, [runtimeMode, user]);

  const calculateNextCycles = useCallback(() => {
    const cycles: NextCycle[] = [];
    const nowSeconds = Math.floor(Date.now() / 1000);
    const validAssets = ['BTC', 'ETH', 'SOL', 'XRP'];
    const validTypes = ['5m', '15m', '1h', '4h'];

    const rawAssets = config?.trading?.market_types?.enabled_assets ||
      (config?.trading?.buy_triggers ?
        [...new Set(config.trading.buy_triggers.flatMap((t: any) => t.assets || []))] :
        ['BTC', 'ETH', 'SOL', 'XRP']);
    const enabledAssets = (Array.isArray(rawAssets) ? rawAssets : [rawAssets])
      .map((a: string) => typeof a === 'string' ? a.replace(/#.*$/, '').trim().toUpperCase() : a)
      .filter((a: string) => validAssets.includes(a));

    const rawTypes = config?.trading?.market_types?.enabled_types ||
      (config?.trading?.buy_triggers ?
        [...new Set(config.trading.buy_triggers.flatMap((t: any) => t.market_types || []))] :
        ['5m', '15m', '1h']);
    const enabledTypes = (Array.isArray(rawTypes) ? rawTypes : [rawTypes])
      .map((t: string) => typeof t === 'string' ? t.replace(/#.*$/, '').trim().toLowerCase() : t)
      .filter((t: string) => validTypes.includes(t));

    for (const asset of enabledAssets) {
      for (const marketType of enabledTypes) {
        const cycle = getNextCycleInfo(asset, marketType, nowSeconds);
        if (cycle) {
          cycles.push(cycle);
        }
      }
    }

    cycles.sort((a, b) => a.startsIn - b.startsIn);
    setNextCycles(cycles.slice(0, 8));
  }, [config]);

  useEffect(() => {
    void loadConfig();

    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);

    return () => clearInterval(interval);
  }, [loadConfig]);

  useEffect(() => {
    if (config) {
      calculateNextCycles();
    }
  }, [calculateNextCycles, config, currentTime]);

  function getNextCycleInfo(asset: string, marketType: string, nowSeconds: number): NextCycle | null {
    const type = marketType.toLowerCase();
    const assetLower = asset.toLowerCase();

    let intervalSeconds: number;
    let overlapSeconds: number;

    switch (type) {
      case '5m':
        intervalSeconds = 5 * 60;
        overlapSeconds = 2 * 60;
        break;
      case '15m':
        intervalSeconds = 15 * 60;
        overlapSeconds = 6 * 60;
        break;
      case '1h':
        intervalSeconds = 60 * 60;
        overlapSeconds = 6 * 60;
        break;
      case '4h':
        intervalSeconds = 4 * 60 * 60;
        overlapSeconds = 6 * 60;
        break;
      default:
        return null;
    }

    let currentCycleStart: number;
    let nextCycleStart: number;

    if (type === '4h') {
      const offsetSeconds = 3600;
      const baseTime = nowSeconds - offsetSeconds;
      currentCycleStart = (Math.floor(baseTime / intervalSeconds) * intervalSeconds) + offsetSeconds;
      nextCycleStart = currentCycleStart + intervalSeconds;
    } else {
      currentCycleStart = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
      nextCycleStart = currentCycleStart + intervalSeconds;
    }

    const currentCycleEnd = currentCycleStart + intervalSeconds;
    const timeLeftInCurrentCycle = currentCycleEnd - nowSeconds;

    if (timeLeftInCurrentCycle > overlapSeconds) {
      return null;
    }

    const countdownToNextEnd = timeLeftInCurrentCycle + intervalSeconds;

    let slug: string;
    if (type === '5m' || type === '15m') {
      slug = `${assetLower}-updown-${type}-${nextCycleStart}`;
    } else if (type === '4h') {
      slug = `${assetLower}-updown-4h-${nextCycleStart}`;
    } else if (type === '1h') {
      const assetNameMap: Record<string, string> = {
        'btc': 'bitcoin', 'eth': 'ethereum', 'sol': 'solana', 'xrp': 'xrp'
      };
      const fullName = assetNameMap[assetLower] || assetLower;
      const nextDate = new Date(nextCycleStart * 1000);
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        hour12: true
      });
      const parts = formatter.formatToParts(nextDate);
      let month = '', day = '', year = '', hour = '', ampm = '';
      for (const p of parts) {
        if (p.type === 'month') month = p.value.toLowerCase();
        if (p.type === 'day') day = p.value;
        if (p.type === 'year') year = p.value;
        if (p.type === 'hour') hour = p.value;
        if (p.type === 'dayPeriod') ampm = p.value.toLowerCase();
      }
      slug = `${fullName}-up-or-down-${month}-${day}-${year}-${hour}${ampm}-et`;
    } else {
      slug = '';
    }

    return {
      asset: asset.toUpperCase(),
      marketType: marketType.toUpperCase(),
      startsIn: countdownToNextEnd,
      duration: intervalSeconds,
      overlapTime: intervalSeconds,
      slug
    };
  }

  function formatTime(seconds: number): string {
    if (seconds <= 0) return 'Now';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${secs}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${secs}s`;
    }
    return `${secs}s`;
  }

  function formatDuration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (hours > 0 && minutes > 0) {
      return `${hours}h ${minutes}m`;
    } else if (hours > 0) {
      return `${hours}h`;
    }
    return `${minutes}m`;
  }

  const enabledAssets = (() => {
    const val = config?.trading?.market_types?.enabled_assets;
    if (val) {
      const arr = Array.isArray(val) ? val : [val];
      return arr.map((a: string) => {
        if (typeof a !== 'string') return a;
        return a.replace(/#.*$/, '').trim().toUpperCase();
      }).filter((a: string) => ['BTC', 'ETH', 'SOL', 'XRP'].includes(a));
    }
    if (config?.trading?.buy_triggers && Array.isArray(config.trading.buy_triggers)) {
      return Array.from(new Set<string>(
        config.trading.buy_triggers.flatMap((trigger: any) => {
          const a = trigger.assets;
          return Array.isArray(a) ? a : (a ? [a] : []);
        })
      )).sort();
    }
    return [] as string[];
  })();

  const enabledTypes = (() => {
    const val = config?.trading?.market_types?.enabled_types;
    const typeOrder = ['5m', '15m', '1h', '4h'];
    if (val) {
      const arr = Array.isArray(val) ? val : [val];
      return arr.map((t: string) => {
        if (typeof t !== 'string') return t;
        return t.replace(/#.*$/, '').trim().toLowerCase();
      }).filter((t: string) => typeOrder.includes(t))
        .sort((a: string, b: string) => typeOrder.indexOf(a) - typeOrder.indexOf(b));
    }
    if (config?.trading?.buy_triggers && Array.isArray(config.trading.buy_triggers)) {
      return Array.from(new Set<string>(
        config.trading.buy_triggers.flatMap((trigger: any) => {
          const mt = trigger.market_types;
          return Array.isArray(mt) ? mt : (mt ? [mt] : []);
        })
      )).sort();
    }
    return [] as string[];
  })();

  const isDryRun = resolvedMode?.isDryRun ?? (config?.mode?.dry_run ?? true);
  const tradeSize = Math.max(10, config?.execution?.trade_size || 10);
  const dryTradeSize = Math.max(10, config?.trading?.dry_trade_size || tradeSize);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="border border-white/20 p-4">
        <div className="flex items-center gap-2 mb-4">
          <Coins className="w-4 h-4 text-blue-400" />
          <h3 className="font-mono text-sm text-white/70">ENABLED MARKETS</h3>
          {resolvedMode && (
            <span className={`border px-2 py-0.5 text-[10px] font-mono ${
              resolvedMode.isSimulation
                ? 'border-yellow-500/50 bg-yellow-500/20 text-yellow-400'
                : resolvedMode.isCanary
                  ? 'border-orange-500/50 bg-orange-500/20 text-orange-400'
                  : 'border-green-500/50 bg-green-500/20 text-green-400'
            }`}>
              {getRuntimeModeLabel(resolvedMode.kind).toUpperCase()}
            </span>
          )}
        </div>

        <div className="space-y-3">
          <div>
            <p className="text-xs font-mono text-white/50 mb-1">ASSETS</p>
            <div className="flex flex-wrap gap-2">
              {enabledAssets.length > 0 ? (
                enabledAssets.map((asset: string) => (
                  <span
                    key={asset}
                    className="px-2 py-1 bg-blue-500/20 border border-blue-500/50 text-blue-400 font-mono text-xs"
                  >
                    {asset}
                  </span>
                ))
              ) : (
                <span className="text-xs font-mono text-white/30">No assets configured</span>
              )}
            </div>
          </div>

          <div>
            <p className="text-xs font-mono text-white/50 mb-1">MARKET TYPES</p>
            <div className="flex flex-wrap gap-2">
              {enabledTypes.length > 0 ? (
                enabledTypes.map((type: string) => (
                  <span
                    key={type}
                    className="px-2 py-1 bg-green-500/20 border border-green-500/50 text-green-400 font-mono text-xs"
                  >
                    {type}
                  </span>
                ))
              ) : (
                <span className="text-xs font-mono text-white/30">No types configured</span>
              )}
            </div>
          </div>

          <div>
            <p className="text-xs font-mono text-white/50 mb-1">TRADE SIZE</p>
            <p className="text-lg font-mono">{tradeSize} contracts</p>
          </div>

          {isDryRun && (
            <div>
              <p className="text-xs font-mono text-blue-400 mb-1">DRY RUN TRADE SIZE</p>
              <p className="text-lg font-mono text-blue-400">{dryTradeSize} contracts</p>
            </div>
          )}

          {resolvedMode?.isShadow && (
            <div className="border border-yellow-500/30 bg-yellow-500/10 p-3">
              <p className="text-xs font-mono text-yellow-300">
                Shadow mode keeps production market reads and the normal signal pipeline, but it blocks live side effects and records shadow-only state.
              </p>
            </div>
          )}

          {resolvedMode?.isCanary && resolvedMode.canary && (
            <div className="border border-orange-500/30 bg-orange-500/10 p-3 space-y-2">
              <p className="text-xs font-mono text-orange-300">CANARY LIMITS</p>
              <p className="text-xs font-mono text-white/70">
                Max concurrent positions: {resolvedMode.canary.max_concurrent_positions}
              </p>
              <p className="text-xs font-mono text-white/70">
                Max total exposure: ${resolvedMode.canary.max_total_exposure.toFixed(2)}
              </p>
              <p className="text-xs font-mono text-white/70">
                Max trade size: {resolvedMode.canary.max_trade_size}
              </p>
              <p className="text-xs font-mono text-white/70">
                Orders/min: {resolvedMode.canary.max_orders_per_minute ?? 'Not capped'}
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="border border-white/20 p-4">
        <div className="flex items-center gap-2 mb-4">
          <Clock className="w-4 h-4 text-yellow-400" />
          <h3 className="font-mono text-sm text-white/70">NEXT MARKET CYCLES</h3>
        </div>

        <div className="space-y-2 max-h-48 overflow-y-auto">
          {nextCycles.length > 0 ? (
            nextCycles.map((cycle, idx) => (
              <div
                key={`${cycle.asset}-${cycle.marketType}-${idx}`}
                className="flex items-center justify-between p-2 bg-white/5 border border-white/10"
              >
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-3 h-3 text-green-400" />
                  <span className="font-mono text-xs font-bold text-white">
                    {cycle.asset}
                  </span>
                  <span className="font-mono text-xs text-white/70">
                    {cycle.marketType}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-white/40">
                    {formatDuration(cycle.duration)}
                  </span>
                  <span className="font-mono text-xs text-yellow-400">
                    {formatTime(cycle.startsIn)}
                  </span>
                </div>
              </div>
            ))
          ) : (
            <p className="text-xs font-mono text-white/30">
              {config ? 'No upcoming cycles in overlap window' : 'No market cycles configured'}
            </p>
          )}
        </div>
      </div>

    </div>
  );
}

export function HistoricalAnalysisStatus() {
  const { user } = useAuth();
  const [analysisStatus, setAnalysisStatus] = useState<any[]>([]);
  const [aiCacheStatus, setAiCacheStatus] = useState<any[]>([]);

  useEffect(() => {
    if (!user) return;

    async function load() {
      const { data: statusData } = await supabase
        .from('ai_analysis_status')
        .select('asset, timeframe, status, progress_pct, message, completed_at')
        .order('started_at', { ascending: false });

      if (statusData) {
        const seen = new Set<string>();
        const unique: any[] = [];
        for (const row of statusData) {
          const key = `${row.asset}_${row.timeframe || '15m'}`;
          if (!seen.has(key)) {
            seen.add(key);
            unique.push(row);
          }
        }
        setAnalysisStatus(unique);
      }

      const { data: cacheData } = await supabase
        .from('ai_analysis_cache')
        .select('asset, timeframe, candles_analyzed, last_candle_timestamp, model_used, created_at')
        .eq('analysis_type', 'full_180d')
        .order('created_at', { ascending: false });

      if (cacheData) setAiCacheStatus(cacheData);
    }

    load();

    const channel = supabase
      .channel('ai-status-display')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_analysis_status' }, () => load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_analysis_cache' }, () => load())
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [user]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed': return 'text-green-400';
      case 'failed': return 'text-red-400';
      case 'fetching_candles': case 'computing_indicators': case 'analyzing_ai': return 'text-yellow-400';
      default: return 'text-white/50';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'fetching_candles': return 'FETCHING';
      case 'computing_indicators': return 'COMPUTING';
      case 'analyzing_ai': return 'AI ANALYSIS';
      case 'completed': return 'READY';
      case 'failed': return 'FAILED';
      default: return status.toUpperCase();
    }
  };

  const timeframes = ['5m', '15m', '1h', '4h', '1d'];
  const assets = ['BTC', 'ETH', 'SOL', 'XRP'];

  const getTotalCandlesForAsset = (asset: string) => {
    return aiCacheStatus
      .filter(c => c.asset === asset && c.candles_analyzed > 0)
      .reduce((sum, c) => sum + c.candles_analyzed, 0);
  };

  const getTimeframeStatus = (asset: string, timeframe: string) => {
    const status = analysisStatus.find(s => s.asset === asset && s.timeframe === timeframe);
    const cache = aiCacheStatus.find(c => c.asset === asset && c.timeframe === timeframe);
    return { status, cache };
  };

  const getOverallAssetStatus = (asset: string) => {
    const statuses = timeframes.map(tf => getTimeframeStatus(asset, tf));
    const processing = statuses.find(s => s.status && !['completed', 'failed'].includes(s.status.status));
    if (processing) return { status: processing.status.status, message: processing.status.message };

    const completedCount = statuses.filter(s => s.cache && s.cache.candles_analyzed > 0).length;
    if (completedCount === timeframes.length) return { status: 'completed', message: '' };
    if (completedCount > 0) return { status: 'partial', message: `${completedCount}/${timeframes.length} timeframes` };

    const failed = statuses.find(s => s.status?.status === 'failed');
    if (failed) return { status: 'failed', message: failed.status.message };

    return { status: 'pending', message: '' };
  };

  return (
    <div className="border border-white/20 p-4">
      <div className="flex items-center gap-2 mb-4">
        <Activity className="w-4 h-4 text-cyan-400" />
        <h3 className="font-mono text-sm text-white/70">AI HISTORICAL ANALYSIS (180 DAYS)</h3>
      </div>

      {aiCacheStatus.length > 0 || analysisStatus.length > 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {assets.map((asset) => {
            const overall = getOverallAssetStatus(asset);
            const totalCandles = getTotalCandlesForAsset(asset);
            const isProcessing = overall.status && !['completed', 'failed', 'partial', 'pending'].includes(overall.status);
            const processingStatus = analysisStatus.find(
              s => s.asset === asset && !['completed', 'failed'].includes(s.status)
            );

            return (
              <div key={asset} className="p-3 bg-white/5 border border-white/10">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-mono text-sm font-bold">{asset}</span>
                  <span className={`text-xs font-mono ${getStatusColor(overall.status)}`}>
                    {overall.status === 'partial' ? 'PARTIAL' : getStatusLabel(overall.status)}
                  </span>
                </div>

                {isProcessing && processingStatus && (
                  <>
                    <div className="w-full bg-white/10 h-1.5 mb-1.5">
                      <div
                        className="bg-cyan-400 h-1.5 transition-all duration-500"
                        style={{ width: `${processingStatus.progress_pct}%` }}
                      />
                    </div>
                    <p className="text-xs font-mono text-white/40 truncate">{processingStatus.message}</p>
                  </>
                )}

                {!isProcessing && totalCandles > 0 && (
                  <>
                    <p className="text-xs font-mono text-white/50 mb-1">
                      {totalCandles.toLocaleString()} candles total
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {timeframes.map(tf => {
                        const { cache } = getTimeframeStatus(asset, tf);
                        const hasData = cache && cache.candles_analyzed > 0;
                        return (
                          <span
                            key={tf}
                            className={`text-xs font-mono px-1 ${
                              hasData ? 'bg-green-500/20 text-green-400' : 'bg-white/5 text-white/30'
                            }`}
                            title={hasData ? `${cache.candles_analyzed.toLocaleString()} candles` : 'No data'}
                          >
                            {tf}
                          </span>
                        );
                      })}
                    </div>
                  </>
                )}

                {!isProcessing && totalCandles === 0 && overall.status !== 'pending' && (
                  <p className="text-xs font-mono text-yellow-400">
                    {overall.status === 'failed' ? overall.message || 'Failed' : 'Restart bot to analyze'}
                  </p>
                )}

                {overall.status === 'pending' && (
                  <p className="text-xs font-mono text-white/30">Waiting...</p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-yellow-500/10 border border-yellow-500/50 p-4">
          <p className="text-xs font-mono text-yellow-400">
            No AI analysis data. Start the bot to analyze 180 days of historical data with 12 technical indicators across 4 timeframes.
          </p>
        </div>
      )}
    </div>
  );
}
