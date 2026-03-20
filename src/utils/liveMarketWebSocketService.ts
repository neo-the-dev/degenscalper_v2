import { PolymarketWebSocketStreamer } from './polymarketWebSocket';
import { MarketDataService } from './marketData';
import { timeSync } from './timeSync';

export interface LiveMarketData {
  marketId: string;
  conditionId: string;
  question: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  endDate: string;
  timeLeft: number;
  isActive: boolean;
  upPrice: number;
  downPrice: number;
  upBid: number;
  upAsk: number;
  downBid: number;
  downAsk: number;
  assetPrice: number;
  currentCryptoPrice: number;
  priceToBeat: number;
  percentDiff: number;
  quantity: number;
  reversalProb: number;
  slug: string;
  lastUpdate: number;
  volume: number;
  targetPrice?: number;
  upBestBid: number;
  upBestAsk: number;
  downBestBid: number;
  downBestAsk: number;
}

type MarketUpdateCallback = (markets: LiveMarketData[]) => void;

export class LiveMarketWebSocketService {
  private streamers: Map<string, PolymarketWebSocketStreamer> = new Map();
  private marketDataCache: Map<string, any> = new Map();
  private priceStartCache: Map<string, number> = new Map();
  private updateCallback: MarketUpdateCallback | null = null;
  private assets = ['btc', 'eth', 'sol', 'xrp'];
  private intervals = ['5m', '15m', '1h', '4h'];
  private isStreaming = false;
  private broadcastIntervalId: NodeJS.Timeout | null = null;
  private lastBroadcastTime = 0;

  async startStreaming(callback: MarketUpdateCallback) {
    if (this.isStreaming) {
      console.log('⚠️ Already streaming, ignoring duplicate startStreaming call');
      return;
    }

    console.log('🚀 Starting WebSocket streaming for all markets...');
    this.isStreaming = true;
    this.updateCallback = callback;

    // Clear any stale cache data
    this.marketDataCache.clear();
    console.log('🧹 Cleared market data cache');

    await timeSync.syncWithPolymarket();

    const currentPrices = await this.fetchAllCurrentPrices();

    // Connect to all markets in parallel for faster initial load
    const connectionPromises: Promise<void>[] = [];
    for (const asset of this.assets) {
      for (const interval of this.intervals) {
        connectionPromises.push(this.connectMarket(asset, interval, currentPrices));
      }
    }

    console.log(`⚡ Connecting to ${connectionPromises.length} markets in parallel...`);
    await Promise.all(connectionPromises);
    console.log(`✅ All ${connectionPromises.length} markets connected`);

    // Start polling interval to broadcast updates every 2 seconds
    this.startBroadcastInterval();
  }

  private startBroadcastInterval() {
    // Broadcast live market data every 1.55 seconds (matching server-side polling)
    this.broadcastIntervalId = setInterval(() => {
      if (this.updateCallback) {
        const allMarkets = this.getAllLiveMarkets();
        console.log(`⏰ [1.55s Poll] Broadcasting ${allMarkets.length} markets`);

        // Log sample prices for debugging
        if (allMarkets.length > 0) {
          const sample = allMarkets[0];
          console.log(`⏰ Sample prices being broadcast: ${sample.asset} ${sample.marketType}`, {
            upPrice: `${sample.upPrice.toFixed(0)}¢`,
            downPrice: `${sample.downPrice.toFixed(0)}¢`
          });
        }

        this.updateCallback(allMarkets);
        this.lastBroadcastTime = Date.now();
      }
    }, 1550);
    console.log('⏰ Started 1.55-second broadcast interval');
  }

  private async fetchAllCurrentPrices(): Promise<Map<string, number>> {
    const priceMap = new Map<string, number>();

    const pricePromises = this.assets.map(asset =>
      MarketDataService.getCryptoPrice(asset).then(data => ({
        asset,
        price: data?.price || 0,
        success: !!data && data.price > 0
      }))
    );

    const results = await Promise.all(pricePromises);
    results.forEach(r => {
      priceMap.set(r.asset.toLowerCase(), r.price);
      if (!r.success || r.price === 0) {
        console.error(`❌ Failed to fetch ${r.asset.toUpperCase()} price! Got: ${r.price}`);
      }
    });

    console.log('💰 Current Prices:', Object.fromEntries(priceMap));
    return priceMap;
  }

  private async connectMarket(asset: string, interval: string, currentPrices: Map<string, number>) {
    const key = `${asset}-${interval}`;
    const streamer = new PolymarketWebSocketStreamer();
    this.streamers.set(key, streamer);

    const currentPrice = currentPrices.get(asset.toLowerCase()) || 0;

    const marketTokens = await streamer.streamMarket(
      asset,
      interval,
      async (priceUpdate) => {
        await this.handlePriceUpdate(asset, interval, priceUpdate, currentPrice);
      },
      (error) => {
        console.error(`❌ Error streaming ${asset} ${interval}:`, error);
      },
      () => {
        console.log(`🔄 Reconnecting ${asset} ${interval}...`);
      }
    );

    if (marketTokens) {
      const cacheKey = `${asset}-${interval}`;
      this.marketDataCache.set(cacheKey, {
        ...marketTokens,
        asset: asset.toUpperCase(),
        interval,
        currentPrice
      });

      if (marketTokens.eventStartTime) {
        const startTimestamp = new Date(marketTokens.eventStartTime).getTime();
        const historicalPrice = await MarketDataService.getHistoricalPrice(asset, startTimestamp);
        if (historicalPrice && historicalPrice > 0) {
          this.priceStartCache.set(`start-${marketTokens.conditionId}`, historicalPrice);
          console.log(`📊 ${asset.toUpperCase()} ${interval} start price: $${historicalPrice.toFixed(2)}`);
        }
      }
    }
  }


  private async handlePriceUpdate(asset: string, interval: string, priceUpdate: any, initialCryptoPrice: number) {
    const cacheKey = `${asset}-${interval}`;
    const marketInfo = this.marketDataCache.get(cacheKey);

    if (!marketInfo) {
      console.log(`⚠️ No market info in cache for ${cacheKey}`);
      return;
    }

    // Fetch FRESH crypto price (not the stale initialization price)
    const freshPriceData = await MarketDataService.getCryptoPrice(asset);
    const currentCryptoPrice = freshPriceData?.price || initialCryptoPrice;

    const yesBid = parseFloat(priceUpdate.bestBid);
    const yesAsk = parseFloat(priceUpdate.bestAsk);
    const yesMid = parseFloat(priceUpdate.midPrice);

    console.log(`📊 [${asset.toUpperCase()} ${interval}] Price Update:`, {
      yesBid,
      yesAsk,
      yesMid,
      currentCryptoPrice,
      priceUpdateRaw: priceUpdate
    });

    const noBid = 1 - yesAsk;
    const noAsk = 1 - yesBid;
    const noMid = 1 - yesMid;

    const startPriceKey = `start-${marketInfo.conditionId}`;
    const priceToBeat = this.priceStartCache.get(startPriceKey) || currentCryptoPrice;

    console.log(`🎯 [${asset.toUpperCase()} ${interval}] Prices:`, {
      currentCryptoPrice,
      priceToBeat,
      hasCachedStart: this.priceStartCache.has(startPriceKey)
    });

    const percentDiff = ((currentCryptoPrice - priceToBeat) / priceToBeat) * 100;

    // Use server-synced time for accurate countdown
    const { timeSync } = await import('./timeSync');
    const now = timeSync.getSyncedTime();
    const endTime = new Date(marketInfo.endDate).getTime();
    const timeLeft = Math.max(0, Math.floor((endTime - now) / 1000));
    const isActive = timeLeft > 0;

    console.log(`⏰ ${asset} ${interval} timing:`, {
      now: new Date(now).toISOString(),
      endTime: new Date(endTime).toISOString(),
      timeLeft,
      isActive
    });

    // Determine the likely direction based on current price vs target
    const likelyDirection: 'UP' | 'DOWN' = percentDiff >= 0 ? 'UP' : 'DOWN';

    // Create a single market entry (not both UP and DOWN)
    const liveMarket: LiveMarketData = {
      marketId: marketInfo.conditionId,
      conditionId: marketInfo.conditionId,
      question: marketInfo.question,
      asset: asset.toUpperCase(),
      marketType: interval,
      direction: likelyDirection,
      endDate: marketInfo.endDate,
      timeLeft,
      isActive,
      upPrice: yesMid * 100,
      downPrice: noMid * 100,
      upBid: yesBid * 100,
      upAsk: yesAsk * 100,
      downBid: noBid * 100,
      downAsk: noAsk * 100,
      upBestBid: yesBid * 100,
      upBestAsk: yesAsk * 100,
      downBestBid: noBid * 100,
      downBestAsk: noAsk * 100,
      assetPrice: currentCryptoPrice,
      currentCryptoPrice: currentCryptoPrice,
      priceToBeat,
      targetPrice: priceToBeat,
      percentDiff,
      quantity: 1,
      reversalProb: likelyDirection === 'UP' ? noMid : yesMid,
      slug: priceUpdate.slug,
      lastUpdate: now,
      volume: 0
    };

    const liveMarkets: LiveMarketData[] = [liveMarket];

    this.marketDataCache.set(`${cacheKey}-live`, liveMarkets);
    console.log(`📊 Updated ${asset} ${interval}`, {
      timeLeft: `${timeLeft}s`,
      isActive,
      upPrice: `${liveMarket.upPrice.toFixed(0)}¢`,
      downPrice: `${liveMarket.downPrice.toFixed(0)}¢`,
      yesMid: priceUpdate.midPrice,
      timestamp: new Date().toISOString()
    });

    // Don't broadcast immediately on every price update to avoid excessive callbacks
    // The 1.55-second interval will handle broadcasts
    const timeSinceLastBroadcast = now - this.lastBroadcastTime;

    // Only broadcast immediately if it's been more than 1.55 seconds
    if (timeSinceLastBroadcast >= 1550 && this.updateCallback) {
      const allMarkets = this.getAllLiveMarkets();
      console.log(`📡 [Immediate] Broadcasting ${allMarkets.length} active markets to UI`);
      this.updateCallback(allMarkets);
      this.lastBroadcastTime = now;
    }
  }

  private getAllLiveMarkets(): LiveMarketData[] {
    const allMarkets: LiveMarketData[] = [];

    this.marketDataCache.forEach((value, key) => {
      if (key.endsWith('-live') && Array.isArray(value)) {
        allMarkets.push(...value);
      }
    });

    // Deduplicate by conditionId only (since we now only create one entry per market)
    const seen = new Set<string>();
    const uniqueMarkets = allMarkets.filter(m => {
      const key = m.conditionId;
      if (seen.has(key)) {
        console.warn(`⚠️ Duplicate market filtered: ${m.asset} ${m.marketType} ${m.direction}`);
        return false;
      }
      seen.add(key);
      return true;
    });

    const activeMarkets = uniqueMarkets.filter(m => m.isActive);
    console.log(`📦 Total: ${allMarkets.length}, Unique: ${uniqueMarkets.length}, Active: ${activeMarkets.length}`);
    return activeMarkets;
  }

  stopStreaming() {
    console.log('🛑 Stopping all WebSocket streams...');

    // Stop the broadcast interval
    if (this.broadcastIntervalId) {
      clearInterval(this.broadcastIntervalId);
      this.broadcastIntervalId = null;
      console.log('⏰ Stopped broadcast interval');
    }

    this.streamers.forEach(streamer => streamer.disconnect());
    this.streamers.clear();

    this.marketDataCache.clear();
    this.updateCallback = null;
    this.isStreaming = false;
  }
}

export const liveMarketWebSocketService = new LiveMarketWebSocketService();
