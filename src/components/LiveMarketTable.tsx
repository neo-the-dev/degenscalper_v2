import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { MarketAnalysis } from '../utils/marketAnalysis';

interface LiveMarketTableProps {
  markets: MarketAnalysis[];
  config?: any;
}

export function LiveMarketTable({ markets, config }: LiveMarketTableProps) {
  const [currentTime, setCurrentTime] = useState(Date.now());

  // Update time every second for live countdowns
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const formatTime = useCallback((seconds: number) => {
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
  }, []);

  const sortedMarkets = useMemo(() => {
    const seen = new Set<string>();
    const uniqueMarkets = markets.filter(m => {
      const key = m.marketId;
      if (seen.has(key)) return false;
      seen.add(key);

      const lastUpdate = m.lastUpdate || currentTime;
      const elapsed = Math.floor((currentTime - lastUpdate) / 1000);
      const realTimeLeft = m.timeLeft - elapsed;
      if (realTimeLeft <= 0) return false;

      return true;
    });

    return [...uniqueMarkets].sort((a, b) => {
      // Normalize to lowercase for comparison
      const typeOrder: Record<string, number> = { '5m': 0, '15m': 1, '1h': 2, '4h': 3 };
      const assetOrder: Record<string, number> = { 'btc': 0, 'eth': 1, 'sol': 2, 'xrp': 3 };

      const aType = a.marketType.toLowerCase();
      const bType = b.marketType.toLowerCase();
      const aAsset = a.asset.toLowerCase();
      const bAsset = b.asset.toLowerCase();

      const typeCompare = (typeOrder[aType] ?? 99) - (typeOrder[bType] ?? 99);
      if (typeCompare !== 0) return typeCompare;

      const assetCompare = (assetOrder[aAsset] ?? 99) - (assetOrder[bAsset] ?? 99);
      if (assetCompare !== 0) return assetCompare;

      return a.direction === 'UP' ? -1 : 1;
    });
  }, [markets, currentTime]);

  return (
    <div className="overflow-x-auto">
      {markets.length > 0 && (
        <div className="mb-2 px-2 py-1 bg-green-500/10 border border-green-500/30 rounded text-xs text-green-400 flex items-center gap-2">
          <span className="inline-block w-2 h-2 bg-green-400 rounded-full animate-pulse"></span>
          Server refresh active - The scheduler pushes fresh rows and this tab requests a rescue refresh if the stream falls behind
        </div>
      )}
      <table className="w-full font-mono text-xs">
        <thead>
          <tr className="border-b border-white/20 bg-black">
            <th className="text-left px-3 py-2 text-white/70 font-normal">Market Question</th>
            <th className="text-center px-3 py-2 text-white/70 font-normal">Type</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Up (¢)</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Up ($)</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Down (¢)</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Down ($)</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Asset Price</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Price to Beat</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">% Diff</th>
            <th className="text-center px-3 py-2 text-white/70 font-normal">Q</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Reversal P</th>
            <th className="text-center px-3 py-2 text-white/70 font-normal">Outcome</th>
            <th className="text-right px-3 py-2 text-white/70 font-normal">Countdown</th>
            <th className="text-center px-3 py-2 text-white/70 font-normal">Signal</th>
          </tr>
        </thead>
        <tbody>
          {sortedMarkets.length === 0 ? (
            <tr>
              <td colSpan={14} className="px-3 py-8 text-center">
                <div className="text-white/50">
                  <p className="font-mono text-sm">No active markets found</p>
                  {markets.length > 0 ? (
                    <p className="font-mono text-xs mt-2">
                      {markets.length} markets available, but filtered by your config settings
                    </p>
                  ) : (
                    <div className="font-mono text-xs mt-2">
                      <p className="text-blue-400 mb-1">Click "Start Trading" to begin 24/7 server-side polling</p>
                      <p className="text-white/40">Market data will sync in real time while an authenticated session is running</p>
                    </div>
                  )}
                </div>
              </td>
            </tr>
          ) : (
            sortedMarkets.map((market, idx) => {
            const isUpDirection = market.direction === 'UP';
            const priceToUse = isUpDirection ? market.upPrice : market.downPrice;

            // Calculate real-time countdown
            const lastUpdateTime = market.lastUpdate || Date.now();
            const timeSinceUpdate = Math.floor((currentTime - lastUpdateTime) / 1000);
            const liveTimeLeft = Math.max(0, market.timeLeft - timeSinceUpdate);

            // Only show outcome if market has ended (timeLeft = 0) and outcome is available
            const outcome = liveTimeLeft === 0 && market.outcome ? market.outcome : '?';
            const signal = market.buySignal ? 'BUY' : market.sellSignal ? 'SELL' : '-';

            // Check if this is the first row of a new type group
            const isNewTypeGroup = idx === 0 || sortedMarkets[idx - 1].marketType !== market.marketType;

            return (
              <React.Fragment key={`${market.marketId}-${market.direction}`}>
                {isNewTypeGroup && idx > 0 && (
                  <tr className="border-t-2 border-white/20">
                    <td colSpan={14} className="py-0"></td>
                  </tr>
                )}
              <tr
                className={`border-b border-white/10 hover:bg-white/5 transition-colors duration-150 ${
                  market.buySignal ? 'bg-green-500/10' : market.sellSignal ? 'bg-red-500/10' : ''
                } ${market.isNextCycle ? 'border-l-4 border-l-yellow-400' : ''}`}
              >
                <td className="px-3 py-2 text-white/90 max-w-xs truncate">
                  {market.isNextCycle && (
                    <span className="text-yellow-400 text-xs mr-2">▶ NEXT</span>
                  )}
                  {market.question || `${market.asset} ${market.direction === 'UP' ? 'Up' : 'Down'}`}
                </td>
                <td className="text-center px-3 py-2 text-white/70 uppercase">
                  {market.marketType}
                </td>
                <td className="text-right px-3 py-2 text-white">
                  {market.upPrice.toFixed(0)}¢
                </td>
                <td className="text-right px-3 py-2 text-white/70">
                  ${(market.upPrice / 100).toFixed(2)}
                </td>
                <td className="text-right px-3 py-2 text-white">
                  {market.downPrice.toFixed(0)}¢
                </td>
                <td className="text-right px-3 py-2 text-white/70">
                  ${(market.downPrice / 100).toFixed(2)}
                </td>
                <td className="text-right px-3 py-2 text-white">
                  ${market.cryptoPrice.toFixed(2)}
                </td>
                <td className="text-right px-3 py-2 text-white">
                  ${market.targetPrice?.toFixed(2) || '-'}
                </td>
                <td className={`text-right px-3 py-2 ${
                  market.percentChange > 0 ? 'text-green-400' :
                  market.percentChange < 0 ? 'text-red-400' : 'text-white/70'
                }`}>
                  {market.percentChange > 0 ? '+' : ''}{market.percentChange.toFixed(3)}%
                </td>
                <td className="text-center px-3 py-2 text-white/70">
                  {market.quartile}
                </td>
                <td
                  className={`text-right px-3 py-2 ${
                    market.reversalProb < 0.2 ? 'text-green-400' :
                    market.reversalProb < 0.4 ? 'text-cyan-400' :
                    market.reversalProb < 0.6 ? 'text-yellow-400' : 'text-orange-400'
                  }`}
                  title={market.aiAnalysisSummary || ''}
                >
                  {(market.reversalProb * 100).toFixed(2)}%
                </td>
                <td className={`text-center px-3 py-2 font-bold ${
                  outcome === 'UP' ? 'text-green-400' :
                  outcome === 'DOWN' ? 'text-red-400' : 'text-white/50'
                }`}>
                  {outcome}
                </td>
                <td className="text-right px-3 py-2 text-white">
                  {formatTime(liveTimeLeft)}
                </td>
                <td className={`text-center px-3 py-2 font-bold ${
                  signal === 'BUY' ? 'text-green-400' :
                  signal === 'SELL' ? 'text-red-400' : 'text-white/50'
                }`}>
                  {signal}
                </td>
              </tr>
              </React.Fragment>
            );
          })
          )}
        </tbody>
      </table>
    </div>
  );
}
