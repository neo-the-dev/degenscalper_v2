import React from 'react';
import { Clock, TrendingUp, TrendingDown, Activity, Target } from 'lucide-react';
import { MarketAnalysis } from '../utils/marketAnalysis';
import { LiveMarketData } from '../utils/polymarketApi';

interface LiveMarketDisplayProps {
  markets: MarketAnalysis[];
  nextCycles: Map<string, LiveMarketData[]>;
}

export function LiveMarketDisplay({ markets, nextCycles }: LiveMarketDisplayProps) {
  const formatTime = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${secs}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${secs}s`;
    } else {
      return `${secs}s`;
    }
  };

  const getNextCycle = (asset: string, marketType: string) => {
    const key = `${asset}-${marketType}`;
    const cycles = nextCycles.get(key);
    return cycles && cycles.length > 0 ? cycles[0] : null;
  };

  const groupedMarkets = markets.reduce((acc, market) => {
    const key = `${market.asset}-${market.marketType}`;
    if (!acc[key]) {
      acc[key] = [];
    }
    acc[key].push(market);
    return acc;
  }, {} as Record<string, MarketAnalysis[]>);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-blue-400 mb-4">
        <Activity className="w-5 h-5" />
        <h2 className="text-xl font-semibold">LIVE MARKETS</h2>
      </div>

      {Object.entries(groupedMarkets).map(([key, marketGroup]) => {
        const [asset, marketType] = key.split('-');
        const upMarket = marketGroup.find(m => m.direction === 'UP');
        const downMarket = marketGroup.find(m => m.direction === 'DOWN');
        const market = upMarket || downMarket;

        if (!market) return null;

        const nextCycle = getNextCycle(asset, marketType);

        return (
          <div
            key={key}
            className="bg-gray-800 border border-gray-700 rounded-lg p-4 hover:border-blue-500 transition-colors"
          >
            <div className="flex justify-between items-start mb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-2xl font-bold text-white">{asset}</h3>
                  <span className="px-2 py-1 bg-blue-600 text-white text-sm font-semibold rounded">
                    {marketType.toUpperCase()}
                  </span>
                </div>
                <div className="text-gray-400 text-sm mt-1">
                  Current Price: ${market.cryptoPrice.toFixed(2)}
                  {market.targetPrice && (
                    <span className="ml-2">
                      | Target: ${market.targetPrice.toFixed(2)}
                    </span>
                  )}
                </div>
              </div>

              <div className="text-right">
                <div className="flex items-center gap-2 text-yellow-400">
                  <Clock className="w-4 h-4" />
                  <span className="font-mono text-lg">{formatTime(market.timeLeft)}</span>
                </div>
                <div className="text-gray-400 text-sm mt-1">Time Remaining</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 mb-4">
              {upMarket && (
                <div
                  className={`p-3 rounded-lg border-2 ${
                    upMarket.buySignal
                      ? 'bg-green-900/20 border-green-500'
                      : 'bg-gray-900/50 border-gray-700'
                  }`}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <TrendingUp className="w-5 h-5 text-green-400" />
                    <span className="font-semibold text-green-400">UP</span>
                    {upMarket.buySignal && (
                      <span className="ml-auto px-2 py-0.5 bg-green-500 text-white text-xs font-bold rounded">
                        BUY SIGNAL
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <div className="text-gray-400">Price</div>
                      <div className="text-white font-mono">{upMarket.upPrice.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Best Bid</div>
                      <div className="text-white font-mono">{upMarket.upBestBid.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Best Ask</div>
                      <div className="text-white font-mono">{upMarket.upBestAsk.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Rev. Prob</div>
                      <div className="text-white font-mono">
                        {(upMarket.reversalProb * 100).toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  {upMarket.buySignal && upMarket.buyTriggerName && (
                    <div className="mt-2 pt-2 border-t border-gray-700">
                      <div className="text-xs text-gray-400">Trigger: {upMarket.buyTriggerName}</div>
                    </div>
                  )}
                </div>
              )}

              {downMarket && (
                <div
                  className={`p-3 rounded-lg border-2 ${
                    downMarket.buySignal
                      ? 'bg-red-900/20 border-red-500'
                      : 'bg-gray-900/50 border-gray-700'
                  }`}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <TrendingDown className="w-5 h-5 text-red-400" />
                    <span className="font-semibold text-red-400">DOWN</span>
                    {downMarket.buySignal && (
                      <span className="ml-auto px-2 py-0.5 bg-red-500 text-white text-xs font-bold rounded">
                        BUY SIGNAL
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <div className="text-gray-400">Price</div>
                      <div className="text-white font-mono">{downMarket.downPrice.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Best Bid</div>
                      <div className="text-white font-mono">{downMarket.downBestBid.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Best Ask</div>
                      <div className="text-white font-mono">{downMarket.downBestAsk.toFixed(2)}¢</div>
                    </div>
                    <div>
                      <div className="text-gray-400">Rev. Prob</div>
                      <div className="text-white font-mono">
                        {(downMarket.reversalProb * 100).toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  {downMarket.buySignal && downMarket.buyTriggerName && (
                    <div className="mt-2 pt-2 border-t border-gray-700">
                      <div className="text-xs text-gray-400">Trigger: {downMarket.buyTriggerName}</div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-4 pt-3 border-t border-gray-700 text-sm">
              <div>
                <div className="text-gray-400">% Change</div>
                <div
                  className={`font-mono ${
                    market.percentChange > 0 ? 'text-green-400' : 'text-red-400'
                  }`}
                >
                  {market.percentChange > 0 ? '+' : ''}
                  {market.percentChange.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="text-gray-400">Time Factor</div>
                <div className="font-mono text-white">{(market.timeFactor * 100).toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-gray-400">Change Factor</div>
                <div className="font-mono text-white">{market.changeFactor.toFixed(2)}</div>
              </div>
            </div>

            {nextCycle && nextCycle.marketId !== market.marketId && (
              <div className="mt-3 pt-3 border-t border-gray-700">
                <div className="flex items-center gap-2 text-sm text-blue-400">
                  <Target className="w-4 h-4" />
                  <span>Next Cycle: {formatTime(nextCycle.timeLeft)}</span>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {markets.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          <Activity className="w-12 h-12 mx-auto mb-3 opacity-50" />
          <p>No active markets found</p>
          <p className="text-sm mt-1">Waiting for Polymarket data...</p>
        </div>
      )}
    </div>
  );
}
