import { useEffect, useState, useRef, useCallback } from 'react';
import { PolymarketWebSocketStreamer } from '../utils/polymarketWebSocket';

interface MarketData {
  asset: string;
  interval: string;
  slug: string;
  midPrice: number;
  bestBid: number;
  bestAsk: number;
  conditionId?: string;
  question?: string;
  endDate?: string;
  eventStartTime?: string;
  lastUpdate: number;
}

interface UsePolymarketWebSocketOptions {
  asset: string;
  interval: '5m' | '15m' | '1h' | '4h';
  enabled?: boolean;
  onError?: (error: any) => void;
}

export function usePolymarketWebSocket({
  asset,
  interval,
  enabled = true,
  onError
}: UsePolymarketWebSocketOptions) {
  const [marketData, setMarketData] = useState<MarketData | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const streamerRef = useRef<PolymarketWebSocketStreamer | null>(null);
  const currentSlugRef = useRef<string>('');

  const checkForNewCycle = useCallback(() => {
    if (!streamerRef.current) return false;

    const newSlug = streamerRef.current.generateSlug(asset, interval);
    const hasNewCycle = newSlug !== currentSlugRef.current;

    if (hasNewCycle) {
      console.log(`🔄 NEW CYCLE DETECTED: ${currentSlugRef.current} → ${newSlug}`);
      currentSlugRef.current = newSlug;
      return true;
    }

    return false;
  }, [asset, interval]);

  useEffect(() => {
    if (!enabled) {
      if (streamerRef.current) {
        streamerRef.current.disconnect();
        setIsConnected(false);
      }
      return;
    }

    const streamer = new PolymarketWebSocketStreamer();
    streamerRef.current = streamer;

    const connectToMarket = async () => {
      try {
        setError(null);

        const marketTokens = await streamer.streamMarket(
          asset,
          interval,
          (priceUpdate) => {
            setMarketData({
              asset: priceUpdate.asset,
              interval: priceUpdate.interval,
              slug: priceUpdate.slug,
              midPrice: parseFloat(priceUpdate.midPrice),
              bestBid: parseFloat(priceUpdate.bestBid),
              bestAsk: parseFloat(priceUpdate.bestAsk),
              lastUpdate: Date.now()
            });
            setIsConnected(true);
          },
          (err) => {
            setError('WebSocket error occurred');
            setIsConnected(false);
            if (onError) onError(err);
          }
        );

        if (marketTokens) {
          currentSlugRef.current = streamer.generateSlug(asset, interval);
          setMarketData(prev => prev ? {
            ...prev,
            conditionId: marketTokens.conditionId,
            question: marketTokens.question,
            endDate: marketTokens.endDate,
            eventStartTime: marketTokens.eventStartTime
          } : null);
        }
      } catch (err) {
        console.error('Failed to connect to market:', err);
        setError('Failed to connect to market');
        setIsConnected(false);
      }
    };

    connectToMarket();

    const cycleCheckInterval = setInterval(() => {
      if (checkForNewCycle()) {
        console.log('🔄 Reconnecting to new market cycle...');
        streamer.disconnect();
        connectToMarket();
      }
    }, 5000);

    return () => {
      clearInterval(cycleCheckInterval);
      streamer.disconnect();
      setIsConnected(false);
    };
  }, [asset, interval, enabled, checkForNewCycle, onError]);

  return {
    marketData,
    isConnected,
    error,
    disconnect: () => streamerRef.current?.disconnect()
  };
}
