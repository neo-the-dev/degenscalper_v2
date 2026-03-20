import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { getRuntimeModeLabel, type RuntimeMode } from '../utils/runtimeMode';
import { canAccessProtectedRuntimeModes, isProtectedRuntimeMode } from '../utils/runtimeModeAccess';
import { History, ExternalLink, TrendingUp, TrendingDown, AlertTriangle, Loader, Filter, Download, RotateCcw } from 'lucide-react';

interface HistoryPosition {
  id: string;
  asset: string;
  market_type: string;
  direction: string;
  quantity: number;
  entry_price: number;
  exit_price: number | null;
  profit_loss: number | null;
  is_dry_run: boolean;
  runtime_mode?: RuntimeMode | null;
  created_at: string;
  closed_at: string | null;
  market_id: string;
  settled: boolean;
  won: boolean | null;
  final_crypto_price?: number | null;
  market_end_time?: string | null;
  entry_asset_price?: number | null;
  exit_asset_price?: number | null;
  entry_reversal_prob?: number | null;
  exit_reversal_prob?: number | null;
  entry_time_left?: number | null;
  is_active: boolean;
}

type FilterMode = 'all' | RuntimeMode;
type ActionMessage = {
  type: 'success' | 'error';
  text: string;
};

export function HistoryPanel() {
  const { user } = useAuth();
  const [positions, setPositions] = useState<HistoryPosition[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [showVpnWarning, setShowVpnWarning] = useState(false);
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resettingHistory, setResettingHistory] = useState(false);
  const [actionMessage, setActionMessage] = useState<ActionMessage | null>(null);
  const canUseProtectedRuntimeModes = canAccessProtectedRuntimeModes(user);

  useEffect(() => {
    if (!canUseProtectedRuntimeModes && (filterMode === 'shadow' || filterMode === 'canary')) {
      setFilterMode('all');
    }
  }, [canUseProtectedRuntimeModes, filterMode]);

  const loadHistory = useCallback(async () => {
    if (!user) return;

    try {
      const { data, error } = await supabase
        .from('positions')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setPositions(data || []);
    } catch (error) {
      console.error('Failed to load history:', error);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadHistory();
      const subscription = supabase
        .channel('history-positions')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'positions',
            filter: `user_id=eq.${user.id}`
          },
          () => {
            void loadHistory();
          }
        )
        .subscribe();

      return () => {
        subscription.unsubscribe();
      };
    }
  }, [user, loadHistory]);

  function getPositionRuntimeMode(position: HistoryPosition): RuntimeMode {
    if (position.runtime_mode) {
      return position.runtime_mode;
    }
    return position.is_dry_run ? 'dry_run' : 'live';
  }

  function formatMarketType(marketType: string): string {
    const normalized = marketType.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normalized.includes('15')) return '15 Minutes';
    if (normalized === '5m' || normalized === '5min' || normalized === '5minute' || normalized === '5minutes' || normalized.startsWith('5')) return '5 Minutes';
    if (normalized.includes('1h') || normalized === '1hour' || normalized.includes('60')) return '1 Hour';
    if (normalized.includes('4h') || normalized === '4hour' || normalized.includes('240')) return '4 Hours';
    return marketType;
  }

  function isNeutralPaperReset(position: HistoryPosition): boolean {
    return !position.is_active &&
      position.is_dry_run &&
      position.closed_at !== null &&
      position.exit_price === null &&
      (position.profit_loss ?? 0) === 0 &&
      position.won === null &&
      !position.settled;
  }

  function getOutcomeLabel(position: HistoryPosition): string {
    if (position.is_active) return 'OPEN';
    if (isNeutralPaperReset(position)) return 'RESET';
    const didWin = position.won !== null ? position.won : (position.profit_loss ?? 0) > 0;
    return didWin ? 'WIN' : 'LOSS';
  }

  function getOutcomeClass(position: HistoryPosition): string {
    if (position.is_active) return 'bg-blue-500/20 text-blue-400';
    if (isNeutralPaperReset(position)) return 'bg-yellow-500/20 text-yellow-400';
    return getOutcomeLabel(position) === 'WIN'
      ? 'bg-green-500/20 text-green-400'
      : 'bg-red-500/20 text-red-400';
  }

  function resolveEntryTimeLeft(position: HistoryPosition): number | null {
    if (position.entry_time_left !== null && position.entry_time_left !== undefined) {
      return position.entry_time_left;
    }

    if (!position.market_end_time) return null;

    const createdAtMs = new Date(position.created_at).getTime();
    const marketEndMs = new Date(position.market_end_time).getTime();
    if (!Number.isFinite(createdAtMs) || !Number.isFinite(marketEndMs)) {
      return null;
    }

    const derivedSeconds = Math.round((marketEndMs - createdAtMs) / 1000);
    return derivedSeconds >= 0 ? derivedSeconds : null;
  }

  function formatProbability(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '';
    const pct = Math.abs(Number(value)) <= 1 ? Number(value) * 100 : Number(value);
    return `${pct.toFixed(2)}%`;
  }

  function formatAssetPrice(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '';
    return Number(value).toFixed(4);
  }

  function formatCents(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '';
    return Number(value).toFixed(1);
  }

  function formatTimeLeft(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return '';
    const totalSeconds = Math.max(0, Math.round(Number(seconds)));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const remainingSeconds = totalSeconds % 60;

    if (hours > 0) return `${hours}h ${minutes}m ${remainingSeconds}s`;
    if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
    return `${remainingSeconds}s`;
  }

  function escapeCsvCell(value: string): string {
    if (/[",\n]/.test(value)) {
      return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
  }

  function getPolymarketUrl(asset: string, marketType: string): string {
    const assetLower = asset.toLowerCase();
    const formattedType = formatMarketType(marketType).toLowerCase().replace(/\s+/g, '-');
    return `https://polymarket.com/markets?_q=${assetLower}%20${formattedType}`;
  }

  function handleExternalLink(url: string) {
    setPendingLink(url);
    setShowVpnWarning(true);
  }

  function confirmNavigation() {
    if (pendingLink) {
      window.open(pendingLink, '_blank', 'noopener,noreferrer');
    }
    setShowVpnWarning(false);
    setPendingLink(null);
  }

  async function exportHistoryCsv() {
    if (filteredPositions.length === 0) {
      setActionMessage({ type: 'error', text: 'There is no history to export for the current filter.' });
      return;
    }

    const headers = [
      'Currency',
      'Market',
      'UP/DOWN',
      'Entry price (cents)',
      'Exit price (cents)',
      'Reversal Probability at time of entry',
      'Asset price at time of entry',
      'Asset price at time of exit',
      'Reversal probability at time of exit',
      'Time left at time of entry',
      'Win or Loss',
      'Amount of contracts bought (QTY)',
      'P&L ($)',
      'Paper/Live',
    ];

    const rows = filteredPositions.map((position) => {
      const exitAssetPrice = position.exit_asset_price ?? position.final_crypto_price ?? null;

      return [
        position.asset,
        formatMarketType(position.market_type),
        position.direction,
        formatCents(position.entry_price),
        formatCents(position.exit_price),
        formatProbability(position.entry_reversal_prob),
        formatAssetPrice(position.entry_asset_price),
        formatAssetPrice(exitAssetPrice),
        formatProbability(position.exit_reversal_prob),
        formatTimeLeft(resolveEntryTimeLeft(position)),
        getOutcomeLabel(position),
        String(position.quantity),
        (position.profit_loss ?? 0).toFixed(2),
        getRuntimeModeLabel(getPositionRuntimeMode(position)),
      ];
    });

    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')),
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);

    link.href = url;
    link.download = `trade-history-${filterMode}-${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);

    setActionMessage({
      type: 'success',
      text: `Exported ${filteredPositions.length} ${filteredPositions.length === 1 ? 'row' : 'rows'} to CSV.`,
    });
  }

  async function resetHistory() {
    if (!user || resettingHistory) return;

    try {
      setResettingHistory(true);
      setActionMessage(null);

      const { data, error } = await supabase.rpc('reset_user_trade_history');
      if (error) throw error;

      const summary = (data ?? {}) as {
        positions_deleted?: number;
        trades_deleted?: number;
        fees_deleted?: number;
      };

      setShowResetConfirm(false);
      await loadHistory();
      setActionMessage({
        type: 'success',
        text: `History cleared: ${summary.positions_deleted ?? 0} positions, ${summary.trades_deleted ?? 0} trades, ${summary.fees_deleted ?? 0} fee records removed.`,
      });
    } catch (error: any) {
      console.error('Failed to reset trade history:', error);
      setActionMessage({
        type: 'error',
        text: error?.message || 'Failed to reset history.',
      });
    } finally {
      setResettingHistory(false);
    }
  }

  const visiblePositions = canUseProtectedRuntimeModes
    ? positions
    : positions.filter((position) => !isProtectedRuntimeMode(getPositionRuntimeMode(position)));

  const filteredPositions = visiblePositions.filter((pos) => (
    filterMode === 'all' ? true : getPositionRuntimeMode(pos) === filterMode
  ));

  const activeCount = filteredPositions.filter(p => p.is_active).length;
  const closedCount = filteredPositions.filter(p => !p.is_active).length;
  const totalClosedHistoryCount = visiblePositions.filter(p => !p.is_active).length;
  const winRateEligibleClosedPositions = filteredPositions.filter(
    p => !p.is_active && !isNeutralPaperReset(p)
  );

  if (loading) {
    return (
      <div className="p-4 md:p-8">
        <div className="flex items-center justify-center py-12">
          <Loader className="w-6 h-6 animate-spin text-white/50" />
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl md:text-2xl font-mono flex items-center gap-3">
            <History className="w-6 h-6" />
            TRADE HISTORY
          </h2>
          <p className="text-sm font-mono text-white/70 mt-1">
            Complete history of all your trades
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <button
            onClick={exportHistoryCsv}
            disabled={filteredPositions.length === 0}
            className="flex items-center justify-center gap-2 px-4 py-2 font-mono text-xs border border-blue-500/50 bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            EXPORT CSV
          </button>
          <button
            onClick={() => setShowResetConfirm(true)}
            disabled={totalClosedHistoryCount === 0 || resettingHistory}
            className="flex items-center justify-center gap-2 px-4 py-2 font-mono text-xs border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${resettingHistory ? 'animate-spin' : ''}`} />
            RESET HISTORY
          </button>
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-white/50" />
            <div className="flex border border-white/20">
              <button
                onClick={() => setFilterMode('all')}
                className={`px-3 py-1.5 font-mono text-xs transition-colors ${
                  filterMode === 'all' ? 'bg-white text-black' : 'hover:bg-white/10'
                }`}
              >
                ALL
              </button>
              <button
                onClick={() => setFilterMode('dry_run')}
                className={`px-3 py-1.5 font-mono text-xs transition-colors border-l border-white/20 ${
                  filterMode === 'dry_run' ? 'bg-yellow-500 text-black' : 'hover:bg-white/10'
                }`}
              >
                DRY RUN
              </button>
              {canUseProtectedRuntimeModes && (
                <button
                  onClick={() => setFilterMode('shadow')}
                  className={`px-3 py-1.5 font-mono text-xs transition-colors border-l border-white/20 ${
                    filterMode === 'shadow' ? 'bg-orange-500 text-black' : 'hover:bg-white/10'
                  }`}
                >
                  SHADOW
                </button>
              )}
              {canUseProtectedRuntimeModes && (
                <button
                  onClick={() => setFilterMode('canary')}
                  className={`px-3 py-1.5 font-mono text-xs transition-colors border-l border-white/20 ${
                    filterMode === 'canary' ? 'bg-amber-400 text-black' : 'hover:bg-white/10'
                  }`}
                >
                  CANARY
                </button>
              )}
              <button
                onClick={() => setFilterMode('live')}
                className={`px-3 py-1.5 font-mono text-xs transition-colors border-l border-white/20 ${
                  filterMode === 'live' ? 'bg-green-500 text-black' : 'hover:bg-white/10'
                }`}
              >
                LIVE
              </button>
            </div>
          </div>
        </div>
      </div>

      {actionMessage && (
        <div className={`border p-4 font-mono text-xs ${
          actionMessage.type === 'success'
            ? 'border-green-500/40 bg-green-500/10 text-green-400'
            : 'border-red-500/40 bg-red-500/10 text-red-400'
        }`}>
          {actionMessage.text}
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50">TOTAL TRADES</p>
          <p className="text-2xl font-mono mt-1">{filteredPositions.length}</p>
        </div>
        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50">ACTIVE</p>
          <p className="text-2xl font-mono mt-1 text-blue-400">{activeCount}</p>
        </div>
        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50">CLOSED</p>
          <p className="text-2xl font-mono mt-1">{closedCount}</p>
        </div>
        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50">WIN RATE</p>
          <p className="text-2xl font-mono mt-1 text-green-400">
            {winRateEligibleClosedPositions.length > 0
              ? `${((winRateEligibleClosedPositions.filter(p => (p.won !== null ? p.won : (p.profit_loss ?? 0) > 0)).length / winRateEligibleClosedPositions.length) * 100).toFixed(1)}%`
              : '0.0%'}
          </p>
        </div>
      </div>

      {filteredPositions.length === 0 ? (
        <div className="border border-white/20 p-8 text-center">
          <History className="w-12 h-12 mx-auto text-white/20 mb-4" />
          <p className="font-mono text-white/50">NO TRADES YET</p>
          <p className="font-mono text-xs text-white/30 mt-2">
            Your trade history will appear here
          </p>
        </div>
      ) : (
        <div className="border border-white/20">
          <div className="hidden md:grid grid-cols-12 gap-2 p-3 border-b border-white/20 bg-white/5 font-mono text-xs text-white/50">
            <div className="col-span-2">MARKET</div>
            <div className="col-span-2">ASSET / DIRECTION</div>
            <div className="col-span-1">ENTRY</div>
            <div className="col-span-1">EXIT</div>
            <div className="col-span-1">QTY</div>
            <div className="col-span-2">P&L</div>
            <div className="col-span-2">STATUS</div>
            <div className="col-span-1">LINK</div>
          </div>

          <div className="divide-y divide-white/10 max-h-[500px] overflow-y-auto">
            {filteredPositions.map((position) => {
              const profitLoss = position.profit_loss ?? 0;
              const isProfit = profitLoss > 0;
              const isLoss = profitLoss < 0;
              const statusClass = getOutcomeClass(position);
              const statusLabel = position.is_active ? 'ACTIVE' : getOutcomeLabel(position);

              return (
                <div
                  key={position.id}
                  className="p-3 hover:bg-white/5 transition-colors"
                >
                  <div className="md:hidden space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 text-xs font-mono ${
                          getPositionRuntimeMode(position) === 'dry_run'
                            ? 'bg-yellow-500/20 text-yellow-400'
                            : getPositionRuntimeMode(position) === 'shadow'
                              ? 'bg-orange-500/20 text-orange-400'
                              : getPositionRuntimeMode(position) === 'canary'
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-green-500/20 text-green-400'
                        }`}>
                          {getRuntimeModeLabel(getPositionRuntimeMode(position)).toUpperCase()}
                        </span>
                        <span className="font-mono text-sm font-bold">{position.asset}</span>
                        <span className={`flex items-center gap-1 text-xs ${
                          position.direction === 'UP' ? 'text-green-400' : 'text-red-400'
                        }`}>
                          {position.direction === 'UP' ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                          {position.direction}
                        </span>
                      </div>
                      <button
                        onClick={() => handleExternalLink(getPolymarketUrl(position.asset, position.market_type))}
                        className="p-1.5 hover:bg-white/10 transition-colors"
                        title="View on Polymarket"
                      >
                        <ExternalLink className="w-4 h-4 text-white/50" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono text-white/70">
                      <span>{formatMarketType(position.market_type)}</span>
                      <span>Entry: {position.entry_price.toFixed(1)}c</span>
                      {position.exit_price !== null && <span>Exit: {position.exit_price.toFixed(1)}c</span>}
                    </div>
                    <div className="flex items-center justify-between">
                      <span className={`text-sm font-mono font-bold ${
                        isProfit ? 'text-green-400' : isLoss ? 'text-red-400' : 'text-white/50'
                      }`}>
                        {position.is_active ? 'OPEN' : `${isProfit ? '+' : ''}$${profitLoss.toFixed(2)}`}
                      </span>
                      <span className={`px-2 py-0.5 text-xs font-mono ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </div>
                  </div>

                  <div className="hidden md:grid grid-cols-12 gap-2 items-center font-mono text-sm">
                    <div className="col-span-2 flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 text-xs ${
                        getPositionRuntimeMode(position) === 'dry_run'
                          ? 'bg-yellow-500/20 text-yellow-400'
                          : getPositionRuntimeMode(position) === 'shadow'
                            ? 'bg-orange-500/20 text-orange-400'
                            : getPositionRuntimeMode(position) === 'canary'
                              ? 'bg-amber-400/20 text-amber-300'
                              : 'bg-green-500/20 text-green-400'
                      }`}>
                        {getRuntimeModeLabel(getPositionRuntimeMode(position)).toUpperCase()}
                      </span>
                      <span className="text-white/70 text-xs">{formatMarketType(position.market_type)}</span>
                    </div>
                    <div className="col-span-2 flex items-center gap-2">
                      <span className="font-bold">{position.asset}</span>
                      <span className={`flex items-center gap-1 text-xs ${
                        position.direction === 'UP' ? 'text-green-400' : 'text-red-400'
                      }`}>
                        {position.direction === 'UP' ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {position.direction}
                      </span>
                    </div>
                    <div className="col-span-1 text-white/70">{position.entry_price.toFixed(1)}c</div>
                    <div className="col-span-1 text-white/70">
                      {position.exit_price !== null ? `${position.exit_price.toFixed(1)}c` : '-'}
                    </div>
                    <div className="col-span-1 text-white/70">{position.quantity}</div>
                    <div className={`col-span-2 font-bold ${
                      isProfit ? 'text-green-400' : isLoss ? 'text-red-400' : 'text-white/50'
                    }`}>
                      {position.is_active ? '-' : `${isProfit ? '+' : ''}$${profitLoss.toFixed(2)}`}
                    </div>
                    <div className="col-span-2">
                      <span className={`px-2 py-1 text-xs ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </div>
                    <div className="col-span-1">
                      <button
                        onClick={() => handleExternalLink(getPolymarketUrl(position.asset, position.market_type))}
                        className="p-1.5 hover:bg-white/10 transition-colors"
                        title="View on Polymarket"
                      >
                        <ExternalLink className="w-4 h-4 text-white/50 hover:text-white" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showResetConfirm && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
          <div className="bg-black border border-red-500/50 max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <RotateCcw className="w-5 h-5" />
              <h3 className="font-mono font-bold">RESET HISTORY</h3>
            </div>
            <div className="space-y-3 text-sm font-mono text-white/80">
              <p>
                {canUseProtectedRuntimeModes
                  ? 'This will permanently delete your closed dry-run, shadow, canary, and live trade history.'
                  : 'This will permanently delete your closed dry-run and live trade history.'}
              </p>
              <p>
                Active positions will stay untouched so the bot and balances remain safe.
              </p>
              <p className="text-white/50 text-xs">
                Closed positions: {totalClosedHistoryCount}
              </p>
            </div>
            <div className="flex gap-3 pt-2">
              <button
                onClick={() => setShowResetConfirm(false)}
                disabled={resettingHistory}
                className="flex-1 px-4 py-2 font-mono text-sm border border-white/20 hover:bg-white/10 transition-colors disabled:opacity-50"
              >
                CANCEL
              </button>
              <button
                onClick={resetHistory}
                disabled={resettingHistory}
                className="flex-1 px-4 py-2 font-mono text-sm bg-red-500 text-white hover:bg-red-400 transition-colors disabled:opacity-50"
              >
                {resettingHistory ? 'RESETTING...' : 'CONFIRM RESET'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showVpnWarning && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
          <div className="bg-black border border-yellow-500/50 max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-3 text-yellow-400">
              <AlertTriangle className="w-6 h-6" />
              <h3 className="font-mono font-bold">GEO-RESTRICTION NOTICE</h3>
            </div>
            <div className="space-y-3 text-sm font-mono text-white/80">
              <p>
                Polymarket is geo-blocked in many countries including the United States.
              </p>
              <p>
                You may need to use a VPN to access the Polymarket website.
              </p>
              <p className="text-white/50 text-xs">
                This link will open in a new tab.
              </p>
            </div>
            <div className="flex gap-3 pt-2">
              <button
                onClick={() => {
                  setShowVpnWarning(false);
                  setPendingLink(null);
                }}
                className="flex-1 px-4 py-2 font-mono text-sm border border-white/20 hover:bg-white/10 transition-colors"
              >
                CANCEL
              </button>
              <button
                onClick={confirmNavigation}
                className="flex-1 px-4 py-2 font-mono text-sm bg-yellow-500 text-black hover:bg-yellow-400 transition-colors"
              >
                CONTINUE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
