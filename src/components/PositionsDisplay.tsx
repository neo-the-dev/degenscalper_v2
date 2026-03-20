import { useState } from 'react';
import { TrendingUp, TrendingDown, Package, X, Loader2 } from 'lucide-react';

interface ActivePosition {
  id?: string;
  marketId: string;
  asset: string;
  marketType: string;
  direction: string;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnL: number;
  timeLeft?: number;
}

interface PositionsDisplayProps {
  positions: ActivePosition[];
  totalPnL: number;
  winRate: number;
  totalTrades: number;
  isSimulation?: boolean;
  runtimeLabel?: string;
  tradeSize?: number;
  onManualSell?: (position: ActivePosition) => Promise<void>;
}

export function PositionsDisplay({
  positions,
  totalPnL,
  winRate,
  totalTrades,
  isSimulation = false,
  runtimeLabel = 'Dry Run',
  tradeSize = 10,
  onManualSell
}: PositionsDisplayProps) {
  const [sellingPositionId, setSellingPositionId] = useState<string | null>(null);
  const [confirmSellPosition, setConfirmSellPosition] = useState<ActivePosition | null>(null);

  async function handleSellClick(position: ActivePosition) {
    setConfirmSellPosition(position);
  }

  async function confirmSell() {
    if (!confirmSellPosition || !onManualSell) return;

    const posId = confirmSellPosition.id || confirmSellPosition.marketId;
    setSellingPositionId(posId);
    setConfirmSellPosition(null);

    try {
      await onManualSell(confirmSellPosition);
    } finally {
      setSellingPositionId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-1 sm:grid-cols-2 ${isSimulation ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4`}>
        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50 mb-1">Total P&L</p>
          <p className={`text-2xl font-mono ${totalPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            {totalPnL >= 0 ? '+' : ''}${totalPnL.toFixed(2)}
          </p>
        </div>

        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50 mb-1">Win Rate</p>
          <p className="text-2xl font-mono">{winRate.toFixed(1)}%</p>
        </div>

        <div className="border border-white/20 p-4">
          <p className="text-xs font-mono text-white/50 mb-1">Total Trades</p>
          <p className="text-2xl font-mono">{totalTrades}</p>
        </div>

        {isSimulation && (
          <div className="border border-blue-500/30 bg-blue-500/5 p-4">
            <div className="flex items-center gap-2 mb-1">
              <Package className="w-3 h-3 text-blue-400" />
              <p className="text-xs font-mono text-blue-400">Contract Size</p>
            </div>
            <p className="text-2xl font-mono text-blue-400">
              {tradeSize} contracts
            </p>
            <p className="text-xs font-mono text-white/40 mt-1">
              Per trade ({runtimeLabel})
            </p>
          </div>
        )}
      </div>

      <div className="border border-white/20">
        <div className="border-b border-white/20 bg-black px-4 py-3">
          <h3 className="font-mono text-sm text-white">ACTIVE POSITIONS ({positions.length})</h3>
        </div>

        <div className="bg-black p-4">
          {positions.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-white/50 font-mono text-sm">NO ACTIVE POSITIONS</p>
            </div>
          ) : (
            <div className="space-y-2">
              {positions.map((position, index) => {
                const posId = position.id || position.marketId;
                const isSelling = sellingPositionId === posId;

                return (
                  <div key={index} className="border border-white/10 p-3 flex items-center justify-between hover:bg-white/5">
                    <div className="flex items-center gap-3">
                      {position.direction === 'UP' ? (
                        <TrendingUp className="w-4 h-4 text-green-400" />
                      ) : (
                        <TrendingDown className="w-4 h-4 text-red-400" />
                      )}
                      <div>
                        <p className="font-mono text-xs">
                          {position.asset} {position.marketType.toUpperCase()} - {position.direction}
                        </p>
                        <p className="font-mono text-xs text-white/50">
                          {position.quantity.toFixed(2)} contracts @ {position.entryPrice.toFixed(2)}c
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="font-mono text-xs text-white/70">
                          Current: {position.currentPrice.toFixed(2)}c
                        </p>
                        <p className={`font-mono text-xs ${position.unrealizedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {position.unrealizedPnL >= 0 ? '+' : ''}${position.unrealizedPnL.toFixed(2)}
                        </p>
                      </div>
                      {onManualSell && (
                        <button
                          onClick={() => handleSellClick(position)}
                          disabled={isSelling}
                          className="flex items-center gap-1 px-3 py-1.5 bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 text-red-400 font-mono text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isSelling ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <X className="w-3 h-3" />
                          )}
                          {isSelling ? 'SELLING...' : 'SELL'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {confirmSellPosition && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-gray-900 border border-red-500/50 rounded-lg max-w-md w-full p-6">
            <div className="flex items-center gap-2 mb-4">
              <X className="w-5 h-5 text-red-400" />
              <h3 className="font-mono text-sm text-red-400">CONFIRM MANUAL SELL</h3>
            </div>
            <div className="mb-4 p-3 bg-black border border-white/10">
              <p className="font-mono text-sm text-white mb-2">
                {confirmSellPosition.asset} {confirmSellPosition.marketType.toUpperCase()} - {confirmSellPosition.direction}
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                <div>
                  <span className="text-white/50">Contracts:</span>
                  <span className="text-white ml-2">{confirmSellPosition.quantity.toFixed(2)}</span>
                </div>
                <div>
                  <span className="text-white/50">Entry:</span>
                  <span className="text-white ml-2">{confirmSellPosition.entryPrice.toFixed(2)}c</span>
                </div>
                <div>
                  <span className="text-white/50">Current:</span>
                  <span className="text-white ml-2">{confirmSellPosition.currentPrice.toFixed(2)}c</span>
                </div>
                <div>
                  <span className="text-white/50">P&L:</span>
                  <span className={`ml-2 ${confirmSellPosition.unrealizedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                    {confirmSellPosition.unrealizedPnL >= 0 ? '+' : ''}${confirmSellPosition.unrealizedPnL.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
            <p className="font-mono text-xs text-white/60 mb-4">
              This will close the simulated position using the currently displayed market price.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setConfirmSellPosition(null)}
                className="flex-1 px-4 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-600 text-white font-mono text-xs transition-colors"
              >
                CANCEL
              </button>
              <button
                onClick={confirmSell}
                className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 border border-red-500 text-white font-mono text-xs transition-colors"
              >
                CONFIRM SELL
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
