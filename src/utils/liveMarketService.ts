import { PolymarketApiService, PolymarketMarket, LiveMarketData } from './polymarketApi';
import { MarketDataService } from './marketData';

export interface LiveMarketState {
  market: PolymarketMarket;
  liveData: LiveMarketData;
  currentAssetPrice: number;
  targetPrice: number;
  percentDiff: number;
  timeLeft: number;
  showNextCycle: boolean;
  nextCycleMarket?: PolymarketMarket;
  nextCycleTimeLeft?: number;
}

export class LiveMarketService {
  private static readonly NEXT_CYCLE_THRESHOLD = 8 * 60; // 8 minutes in seconds

  static async fetchLiveMarketStates(config?: any): Promise<LiveMarketState[]> {
    const states: LiveMarketState[] = [];

    try {
      const activeMarkets = await PolymarketApiService.getActiveMarkets();
      console.log(`[LiveMarket] Processing ${activeMarkets.length} active markets`);

      // Filter by config if provided
      const enabledAssets = config?.trading?.market_types?.enabled_assets || ['BTC', 'ETH', 'SOL', 'XRP'];
      const enabledTypes = config?.trading?.market_types?.enabled_types || ['5m', '15m', '1h', '4h'];

      const filteredMarkets = activeMarkets.filter(market => {
        const parsed = this.parseMarketInfo(market);
        if (!parsed.asset || !parsed.marketType) return false;

        const assetMatch = enabledAssets.includes(parsed.asset);
        const typeMatch = enabledTypes.includes(parsed.marketType);

        return assetMatch && typeMatch;
      });

      console.log(`[LiveMarket] ${filteredMarkets.length} markets match config filters`);

      for (const market of filteredMarkets) {
        const parsed = this.parseMarketInfo(market);
        if (!parsed.asset) continue;

        // Get current asset price
        const priceData = await MarketDataService.getCryptoPrice(parsed.asset);
        if (!priceData) continue;

        const currentAssetPrice = priceData.price;

        // For time-based markets without explicit target price, use current price as target
        // This is an approximation - ideally we'd fetch historical price at market start time
        let targetPrice = parsed.targetPrice;
        if (!targetPrice || targetPrice === 1) {
          targetPrice = currentAssetPrice;
          console.log(`[LiveMarket] Using current price ${currentAssetPrice} as target for ${market.question}`);
        }

        const percentDiff = ((currentAssetPrice - targetPrice) / targetPrice) * 100;

        // Calculate time left
        const timeLeft = this.calculateTimeLeft(market.end_date_iso);

        // Check if we should show next cycle
        const showNextCycle = timeLeft <= this.NEXT_CYCLE_THRESHOLD;

        // Get orderbook data
        const liveData = await PolymarketApiService.getLiveMarketDataForCondition(market.condition_id);

        const state: LiveMarketState = {
          market,
          liveData: liveData || {
            conditionId: market.condition_id,
            upPrice: 50,
            downPrice: 50,
            upVolume: 0,
            downVolume: 0,
            spread: 0,
          },
          currentAssetPrice,
          targetPrice,
          percentDiff,
          timeLeft,
          showNextCycle,
        };

        // If showing next cycle, find the next market
        if (showNextCycle && parsed.marketType) {
          const nextMarket = await this.findNextCycleMarket(
            parsed.asset,
            parsed.marketType,
            market.end_date_iso
          );

          if (nextMarket) {
            state.nextCycleMarket = nextMarket;
            const nextTimeLeft = this.calculateTimeLeft(nextMarket.end_date_iso);
            state.nextCycleTimeLeft = timeLeft + nextTimeLeft;
          }
        }

        states.push(state);
      }

      return states;
    } catch (error) {
      console.error('[LiveMarket] Error fetching live market states:', error);
      return [];
    }
  }

  private static parseMarketInfo(market: PolymarketMarket): {
    asset: string | null;
    marketType: string | null;
    targetPrice: number | null;
  } {
    const slug = market.slug || '';
    const question = market.question || '';

    // Parse asset from slug (bitcoin, ethereum, solana, xrp, btc, eth, sol)
    let asset: string | null = null;
    if (slug.includes('bitcoin') || slug.includes('btc')) asset = 'BTC';
    else if (slug.includes('ethereum') || slug.includes('eth')) asset = 'ETH';
    else if (slug.includes('solana') || slug.includes('sol')) asset = 'SOL';
    else if (slug.includes('xrp')) asset = 'XRP';

    // Parse market type from slug (5m, 15m, 1h, 4h)
    let marketType: string | null = null;
    if (slug.includes('updown-5m') || slug.includes('5-minute')) marketType = '5m';
    else if (slug.includes('updown-15m') || slug.includes('15-minute')) marketType = '15m';
    else if (slug.includes('updown-1h') || slug.includes('up-or-down')) marketType = '1h';
    else if (slug.includes('updown-4h') || slug.includes('4-hour')) marketType = '4h';

    // For time-based up/down markets, try to extract target price from question
    // Format: "Bitcoin Up or Down - March 4, 3:05PM-3:10PM ET"
    // These markets don't have explicit target price - they resolve based on price at start time
    // We'll return a placeholder value of 1 and fetch the actual price later
    const priceRegex = /\$?([0-9,]+\.?\d*)/;
    const priceMatch = question.match(priceRegex);
    let targetPrice = priceMatch ? parseFloat(priceMatch[1].replace(/,/g, '')) : null;

    // If no price in question but we have asset and market type, use placeholder
    // The actual target price will be determined by fetching price at market start time
    if (!targetPrice && asset && marketType) {
      targetPrice = 1; // Placeholder - will be replaced with actual start price
    }

    return { asset, marketType, targetPrice };
  }

  private static calculateTimeLeft(endDateIso: string): number {
    const now = Date.now();
    const end = new Date(endDateIso).getTime();
    const diff = end - now;
    return Math.max(0, Math.floor(diff / 1000)); // seconds
  }

  private static async findNextCycleMarket(
    asset: string,
    marketType: string,
    currentEndDate: string
  ): Promise<PolymarketMarket | null> {
    try {
      // For now, we'll return null and implement this when we have the full cycle detection
      // This would involve checking upcoming markets with the same asset and type
      return null;
    } catch (error) {
      return null;
    }
  }

  static calculateCountdownDisplay(timeLeft: number, nextCycleTimeLeft?: number): string {
    const totalSeconds = nextCycleTimeLeft || timeLeft;
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${seconds}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    } else {
      return `${seconds}s`;
    }
  }
}
