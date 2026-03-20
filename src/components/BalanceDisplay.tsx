import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { PolymarketBalanceService, PolymarketBalance } from '../utils/polymarketBalance';
import { Logger } from '../utils/logger';
import { getWalletVaultStatus } from '../utils/walletVault';
import { callAuthenticatedEdgeFunction, isAuthenticationError } from '../utils/supabaseEdge';
import {
  getRuntimeModeLabel,
  getSimulationBalanceKeys,
  normalizeRuntimeModeConfig,
  resolveRuntimeMode,
  type RuntimeMode,
} from '../utils/runtimeMode';
import { getRuntimeModeSchemaStatus, isRuntimeModeSchemaError } from '../utils/runtimeModeSchema';
import { coerceRuntimeModeForIdentity } from '../utils/runtimeModeAccess';
import { Wallet, TrendingUp, Lock, DollarSign, RefreshCw, RotateCcw } from 'lucide-react';

interface BalanceDisplayProps {
  runtimeMode?: RuntimeMode;
}

export function BalanceDisplay({ runtimeMode }: BalanceDisplayProps) {
  const { user } = useAuth();
  const [balance, setBalance] = useState<PolymarketBalance | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoClaimEnabled, setAutoClaimEnabled] = useState(true);
  const [claiming, setClaiming] = useState(false);
  const [lastClaimed, setLastClaimed] = useState<{ gross: number; fee: number; time: number } | null>(null);
  const [claimFeedback, setClaimFeedback] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [resolvedMode, setResolvedMode] = useState<ReturnType<typeof resolveRuntimeMode> | null>(null);
  const [resetting, setResetting] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const loadBalance = useCallback(async () => {
    if (!user) return;

    try {
      const { data: config } = await supabase
        .from('trading_configs')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      const rawResolvedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...(config?.config_data || {}),
        dry_run: config?.dry_run,
        runtime_mode: runtimeMode ?? config?.runtime_mode,
      }), user.id);
      const effectiveMode = coerceRuntimeModeForIdentity(rawResolvedMode.kind, user);
      const nextResolvedMode = effectiveMode === rawResolvedMode.kind
        ? rawResolvedMode
        : resolveRuntimeMode(normalizeRuntimeModeConfig({
          ...(config?.config_data || {}),
          dry_run: config?.dry_run,
          runtime_mode: runtimeMode ?? config?.runtime_mode,
        }, effectiveMode), user.id);
      setResolvedMode(nextResolvedMode);

      if (nextResolvedMode.isSimulation) {
        const configData = config?.config_data ?? {};
        const balanceKeys = getSimulationBalanceKeys(nextResolvedMode.kind);
        const initialBalance = Number(configData.mode?.[balanceKeys.initial] ?? 1000);
        const availableBalance = Number(configData.mode?.[balanceKeys.current] ?? initialBalance);

        const { data: activePositions } = await supabase
          .from('positions')
          .select('*')
          .eq('user_id', user.id)
          .eq('is_active', true);

        const matchingPositions = (activePositions || []).filter((position: any) => {
          const positionMode = position.runtime_mode || (position.is_dry_run ? 'dry_run' : 'live');
          return positionMode === nextResolvedMode.kind;
        });

        const lockedAmount = matchingPositions.reduce(
          (sum, pos) => sum + ((Number(pos.entry_price || 0) / 100) * Number(pos.quantity || 0)),
          0,
        );

        setBalance({
          totalBalance: availableBalance + lockedAmount,
          availableBalance,
          lockedInPositions: lockedAmount,
          unclaimedWinnings: 0,
          lastUpdated: Date.now(),
        });
        setLoading(false);
        return;
      }

      let walletAddress: string | null = null;

      try {
        const walletStatus = await getWalletVaultStatus();
        if (walletStatus.hasWallet && walletStatus.walletAddress) {
          walletAddress = walletStatus.walletAddress;
        }
      } catch (walletStatusError) {
        if (!isAuthenticationError(walletStatusError)) {
          console.warn('Wallet vault status check failed during balance load:', walletStatusError);
        }
      }

      if (!walletAddress && config?.poly_funder) {
        walletAddress = config.poly_funder;
      } else if (!walletAddress && config?.config_data?.credentials?.poly_funder) {
        walletAddress = config.config_data.credentials.poly_funder;
      }

      if (!walletAddress) {
        console.warn('No wallet address found. Please generate a secure wallet in the WALLET tab.');
        setLoading(false);
        return;
      }

      const balanceData = await PolymarketBalanceService.getBalanceByAddress(walletAddress, user.id);
      setBalance(balanceData);

      await supabase.from('balance_history').insert({
        user_id: user.id,
        total_balance: balanceData.totalBalance,
        available_balance: balanceData.availableBalance,
        locked_in_positions: balanceData.lockedInPositions,
        unclaimed_winnings: balanceData.unclaimedWinnings,
      });

      const lowBalanceThreshold = 50;
      if (balanceData.availableBalance < lowBalanceThreshold && balanceData.availableBalance > 0) {
        await Logger.lowBalance(user.id, balanceData.availableBalance, lowBalanceThreshold);
      }

      setLoading(false);
    } catch (error) {
      console.error('Failed to load balance:', error);
      setBalance(null);
      setLoading(false);
    }
  }, [runtimeMode, user]);

  async function resetSimulationBalance() {
    if (!user || resetting || !resolvedMode?.isSimulation) return;
    setResetting(true);

    try {
      const schemaStatus = await getRuntimeModeSchemaStatus();
      const { data: config } = await supabase
        .from('trading_configs')
        .select('config_data')
        .eq('user_id', user.id)
        .maybeSingle();

      const configData = config?.config_data ?? {};
      const balanceKeys = getSimulationBalanceKeys(resolvedMode.kind);
      const initialBalance = Number(configData.mode?.[balanceKeys.initial] ?? 1000);
      const resetAt = new Date().toISOString();

      const { data: activePositions, error: activePositionsError } = await supabase
        .from('positions')
        .select('*')
        .eq('user_id', user.id)
        .eq('is_active', true);

      if (activePositionsError) {
        throw activePositionsError;
      }

      const matchingPositionIds = (activePositions || [])
        .filter((position: any) => {
          const positionMode = position.runtime_mode || (position.is_dry_run ? 'dry_run' : 'live');
          return positionMode === resolvedMode.kind;
        })
        .map((position: any) => position.id);

      let closedPositions: Array<{ id: string }> = [];
      if (matchingPositionIds.length > 0) {
        const { data, error: closePositionsError } = await supabase
          .from('positions')
          .update({
            is_active: false,
            closed_at: resetAt,
            exit_price: null,
            profit_loss: 0,
            settled: false,
            won: null,
          })
          .in('id', matchingPositionIds)
          .select('id');

        if (closePositionsError) {
          throw closePositionsError;
        }
        closedPositions = data || [];
      }

      const { error: updateConfigError } = await supabase
        .from('trading_configs')
        .update({
          config_data: {
            ...configData,
            mode: {
              ...configData.mode,
              [balanceKeys.current]: initialBalance,
            }
          }
        })
        .eq('user_id', user.id);

      if (updateConfigError) {
        throw updateConfigError;
      }

      const closedCount = closedPositions?.length ?? 0;
      const pluralSuffix = closedCount === 1 ? '' : 's';
      const modeLabel = getRuntimeModeLabel(resolvedMode.kind).toUpperCase();
      const { error: resetLogError } = await supabase.from('bot_logs').insert({
        user_id: user.id,
        ...(schemaStatus.supported ? { runtime_mode: resolvedMode.kind } : {}),
        log_type: 'info',
        message: `[${modeLabel}] Balance reset: restored to $${initialBalance.toFixed(2)} and ${closedCount} active simulated position${pluralSuffix} closed.`,
      });
      if (resetLogError && !isRuntimeModeSchemaError(resetLogError)) {
        console.warn('Failed to write simulation balance reset log:', resetLogError);
      }

      setShowResetConfirm(false);
      await loadBalance();
    } catch (error) {
      console.error('Failed to reset simulation balance:', error);
    } finally {
      setResetting(false);
    }
  }

  const loadAutoClaimSettings = useCallback(async () => {
    if (!user) return;

    const { data } = await supabase
      .from('auto_claim_settings')
      .select('enabled')
      .eq('user_id', user.id)
      .maybeSingle();

    if (data) {
      setAutoClaimEnabled(data.enabled);
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;

    void loadBalance();
    void loadAutoClaimSettings();

    const interval = setInterval(() => {
      void loadBalance();
      void loadAutoClaimSettings();
    }, 30000);

    const positionsChannel = supabase
      .channel(`balance-positions-${user.id}-${runtimeMode || 'resolved'}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'positions',
          filter: `user_id=eq.${user.id}`
        },
        () => { void loadBalance(); }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'trades',
          filter: `user_id=eq.${user.id}`
        },
        () => { void loadBalance(); }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'trading_configs',
          filter: `user_id=eq.${user.id}`
        },
        () => { void loadBalance(); }
      )
      .subscribe();

    return () => {
      clearInterval(interval);
      supabase.removeChannel(positionsChannel);
    };
  }, [loadAutoClaimSettings, loadBalance, runtimeMode, user]);

  async function toggleAutoClaim() {
    if (!user) return;

    const newValue = !autoClaimEnabled;
    setAutoClaimEnabled(newValue);
    setClaimFeedback({
      type: 'info',
      message: newValue
        ? 'Server-side auto-claim enabled. Claim checks will keep running even if this tab is closed.'
        : 'Server-side auto-claim disabled.',
    });

    await supabase
      .from('auto_claim_settings')
      .upsert({
        user_id: user.id,
        enabled: newValue,
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'user_id'
      });
  }

  async function handleClaimWinnings() {
    if (!user || claiming || !resolvedMode?.allowsLiveSideEffects) return;

    setClaiming(true);
    setClaimFeedback(null);

    try {
      const result = await callAuthenticatedEdgeFunction<{
        success: boolean;
        claimed_amount: number;
        fee_amount: number;
        processed: number;
        results?: Array<{ error?: string }>;
      }>({
        functionName: 'trading-worker',
        body: {
          action: 'claim',
          user_id: user.id,
        },
      });

      if (!result.processed || result.claimed_amount <= 0) {
        setClaimFeedback({
          type: 'info',
          message: 'No redeemable winnings were found right now.',
        });
        return;
      }

      setLastClaimed({
        gross: result.claimed_amount,
        fee: result.fee_amount,
        time: Date.now(),
      });
      setClaimFeedback({
        type: 'success',
        message: `Claimed $${(result.claimed_amount - result.fee_amount).toFixed(2)} net across ${result.processed} market${result.processed === 1 ? '' : 's'}.`,
      });
      await loadBalance();
    } catch (error: any) {
      console.error('Manual claim failed:', error);
      setClaimFeedback({
        type: 'error',
        message: error?.message || 'Manual claim failed.',
      });
    } finally {
      setClaiming(false);
    }
  }

  if (loading) {
    return (
      <div className="border border-white/20 p-6">
        <div className="flex items-center gap-2 mb-4">
          <Wallet className="w-5 h-5" />
          <h3 className="font-mono text-sm">POLYMARKET BALANCE</h3>
        </div>
        <div className="text-white/50 font-mono text-xs">Loading balance...</div>
      </div>
    );
  }

  if (!balance) {
    return (
      <div className="border border-white/20 p-6">
        <div className="flex items-center gap-2 mb-4">
          <Wallet className="w-5 h-5" />
          <h3 className="font-mono text-sm">POLYMARKET BALANCE</h3>
        </div>
        <div className="text-white/50 font-mono text-xs">
          Configure your wallet to view balance
        </div>
      </div>
    );
  }

  return (
    <div className="border border-white/20 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Wallet className="w-5 h-5" />
          <h3 className="font-mono text-sm">POLYMARKET BALANCE</h3>
          {resolvedMode && (
            <span className={`border px-2 py-0.5 text-xs font-mono ${
              resolvedMode.isSimulation
                ? 'bg-yellow-500/20 border-yellow-500/50 text-yellow-400'
                : resolvedMode.isCanary
                  ? 'bg-orange-500/20 border-orange-500/50 text-orange-400'
                  : 'bg-green-500/20 border-green-500/50 text-green-400'
            }`}>
              {resolvedMode.kind === 'dry_run' ? 'DRY RUN' : `${getRuntimeModeLabel(resolvedMode.kind).toUpperCase()} MODE`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {resolvedMode?.isSimulation && (
            <button
              onClick={() => setShowResetConfirm(true)}
              className="flex items-center gap-1 px-2 py-1 text-xs font-mono text-yellow-400 hover:bg-yellow-500/10 border border-yellow-500/30 transition-colors"
              title={`Reset ${resolvedMode.label} balance`}
            >
              <RotateCcw className="w-3 h-3" />
              RESET
            </button>
          )}
          <button
            onClick={loadBalance}
            className="p-1 hover:bg-white/10 border border-white/20"
            title="Refresh balance"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
        <div className="border border-white/10 p-4">
          <div className="flex items-center gap-2 mb-2 text-white/60">
            <DollarSign className="w-4 h-4" />
            <span className="font-mono text-xs">TOTAL</span>
          </div>
          <div className="font-mono text-2xl">${balance.totalBalance.toFixed(2)}</div>
        </div>

        <div className="border border-white/10 p-4">
          <div className="flex items-center gap-2 mb-2 text-white/60">
            <TrendingUp className="w-4 h-4" />
            <span className="font-mono text-xs">AVAILABLE</span>
          </div>
          <div className="font-mono text-2xl text-green-400">
            ${balance.availableBalance.toFixed(2)}
          </div>
        </div>

        <div className="border border-white/10 p-4">
          <div className="flex items-center gap-2 mb-2 text-white/60">
            <Lock className="w-4 h-4" />
            <span className="font-mono text-xs">LOCKED</span>
          </div>
          <div className="font-mono text-2xl text-yellow-400">
            ${balance.lockedInPositions.toFixed(2)}
          </div>
        </div>

        <div className="border border-white/10 p-4">
          <div className="flex items-center gap-2 mb-2 text-white/60">
            <DollarSign className="w-4 h-4" />
            <span className="font-mono text-xs">UNCLAIMED</span>
          </div>
          <div className="font-mono text-2xl text-blue-400">
            ${balance.unclaimedWinnings.toFixed(2)}
          </div>
        </div>
      </div>

      {resolvedMode?.allowsLiveSideEffects && balance.unclaimedWinnings > 0 && (
        <div className="mb-3 border border-blue-500/30 bg-blue-500/10 p-3">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-mono text-xs text-blue-300">
                Resolved winnings can be claimed directly from the bot. Auto-claim runs on the server and charges a 0.1% claim fee when funds are redeemed.
              </p>
              <p className="mt-1 font-mono text-[11px] text-white/60">
                Auto-claim is currently <span className={autoClaimEnabled ? 'text-green-400' : 'text-red-400'}>{autoClaimEnabled ? 'ENABLED' : 'DISABLED'}</span>.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={toggleAutoClaim}
                className="px-3 py-2 border border-white/20 font-mono text-xs hover:bg-white/10 transition-colors"
              >
                {autoClaimEnabled ? 'DISABLE AUTO-CLAIM' : 'ENABLE AUTO-CLAIM'}
              </button>
              <button
                onClick={handleClaimWinnings}
                disabled={claiming}
                className="px-3 py-2 border border-blue-400 bg-blue-500/20 text-blue-300 font-mono text-xs hover:bg-blue-500/30 transition-colors disabled:opacity-50"
              >
                {claiming ? 'CLAIMING...' : 'CLAIM NOW'}
              </button>
            </div>
          </div>
        </div>
      )}

      {resolvedMode?.isShadow && (
        <div className="mb-3 border border-yellow-500/30 bg-yellow-500/10 p-3">
          <p className="font-mono text-xs text-yellow-300">
            Shadow mode uses live production reads and the normal signal pipeline, but it never performs live order or claim side effects. The balance shown here is isolated to the shadow runtime.
          </p>
        </div>
      )}

      {resolvedMode?.isCanary && (
        <div className="mb-3 border border-orange-500/30 bg-orange-500/10 p-3">
          <p className="font-mono text-xs text-orange-300">
            Canary mode reads the real wallet and can place live orders, but only inside the explicit canary allowlists and caps from your config.
          </p>
        </div>
      )}

      {resolvedMode?.allowsLiveSideEffects && (
        <div className="border-t border-white/10 pt-3">
          <p className="font-mono text-xs text-white/60">
            Live balances, unclaimed winnings, and claim execution are handled server-side through your configured Polymarket wallet or proxy wallet.
          </p>
        </div>
      )}

      {claimFeedback && (
        <div className={`mt-3 border p-3 ${
          claimFeedback.type === 'error'
            ? 'border-red-500/50 bg-red-500/10'
            : claimFeedback.type === 'success'
              ? 'border-green-500/50 bg-green-500/10'
              : 'border-blue-500/40 bg-blue-500/10'
        }`}>
          <p className={`font-mono text-xs ${
            claimFeedback.type === 'error'
              ? 'text-red-400'
              : claimFeedback.type === 'success'
                ? 'text-green-400'
                : 'text-blue-300'
          }`}>
            {claimFeedback.message}
          </p>
        </div>
      )}

      {lastClaimed && Date.now() - lastClaimed.time < 60000 && (
        <div className="mt-3 bg-green-500/10 border border-green-500/50 p-3">
          <p className="font-mono text-xs text-green-400">
            Claimed ${(lastClaimed.gross - lastClaimed.fee).toFixed(2)} net successfully (${lastClaimed.gross.toFixed(2)} gross, ${lastClaimed.fee.toFixed(4)} fee)
          </p>
        </div>
      )}

      <div className="mt-3 text-white/40 font-mono text-xs">
        Last updated: {new Date(balance.lastUpdated).toLocaleTimeString()}
      </div>

      {showResetConfirm && resolvedMode?.isSimulation && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-gray-900 border border-yellow-500/50 rounded-lg max-w-md w-full p-6">
            <div className="flex items-center gap-2 mb-4">
              <RotateCcw className="w-5 h-5 text-yellow-400" />
              <h3 className="font-mono text-sm text-yellow-400">
                RESET {resolvedMode.isShadow ? 'SHADOW' : 'DRY RUN'} BALANCE
              </h3>
            </div>
            <p className="font-mono text-xs text-white/70 mb-2">This will:</p>
            <ul className="font-mono text-xs text-white/60 list-disc list-inside mb-4 space-y-1">
              <li>Close all active {resolvedMode.isShadow ? 'shadow' : 'paper'} positions</li>
              <li>Reset your balance to the initial amount</li>
            </ul>
            <p className="font-mono text-xs text-yellow-400/80 mb-6">Trade history will be preserved.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowResetConfirm(false)}
                className="flex-1 px-4 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-600 text-white font-mono text-xs transition-colors"
              >
                CANCEL
              </button>
              <button
                onClick={resetSimulationBalance}
                disabled={resetting}
                className="flex-1 px-4 py-2 bg-yellow-600 hover:bg-yellow-700 border border-yellow-500 text-white font-mono text-xs transition-colors disabled:opacity-50"
              >
                {resetting ? 'RESETTING...' : 'CONFIRM RESET'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
