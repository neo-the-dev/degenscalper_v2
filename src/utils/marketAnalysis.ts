import { LiveMarketData } from './polymarketApi';
import { MarketDataService } from './marketData';
import { HistoricalDataService, Asset, Timeframe } from './historicalDataService';
import { BuyTrigger, SellTrigger } from './configParser';

export interface MarketAnalysis {
  marketId: string;
  conditionId: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  question: string;
  quartile: number;
  currentPrice: number;
  cryptoPrice: number;
  targetPrice: number | null;
  timeLeft: number;
  reversalProb: number;
  percentChange: number;
  timeFactor: number;
  changeFactor: number;
  upPrice: number;
  downPrice: number;
  upBestBid: number;
  upBestAsk: number;
  downBestBid: number;
  downBestAsk: number;
  buySignal: boolean;
  sellSignal: boolean;
  buyTriggerName: string | null;
  sellTriggerName: string | null;
  priceAboveTarget: boolean;
  priceBelowTarget: boolean;
  outcome: 'UP' | 'DOWN' | null;
  aiAnalysisSummary: string | null;
  isNextCycle?: boolean;
  lastUpdate?: number;
}

export class MarketAnalysisService {
  static async analyzeMarket(
    market: LiveMarketData,
    buyTriggers: BuyTrigger[],
    sellTriggers: SellTrigger[]
  ): Promise<MarketAnalysis> {
    // Use the current crypto price from the market data (already fetched in polymarketApi)
    // This ensures we use the same fresh price that was just fetched
    const cryptoPrice = market.currentCryptoPrice || 0;

    // Use priceToBeat from market data (the starting price)
    const targetPrice = market.priceToBeat || market.targetPrice || 0;
    const priceAboveTarget = targetPrice ? cryptoPrice > targetPrice : false;
    const priceBelowTarget = targetPrice ? cryptoPrice < targetPrice : false;

    const historicalData = await HistoricalDataService.getHistoricalData(
      market.asset as Asset,
      market.marketType as Timeframe
    );

    const percentChange = this.calculatePercentChange(cryptoPrice, targetPrice);
    const timeFactor = this.calculateTimeFactor(market.timeLeft, market.marketType);
    const changeFactor = this.calculateChangeFactor(percentChange, timeFactor);
    const reversalProb = await this.calculateReversalProbability(
      market,
      cryptoPrice,
      targetPrice,
      historicalData,
      percentChange,
      timeFactor
    );

    const currentPrice = market.direction === 'UP' ? market.upPrice : market.downPrice;

    const buySignal = this.checkBuySignal(
      market,
      currentPrice,
      reversalProb,
      percentChange,
      priceAboveTarget,
      buyTriggers
    );

    const sellSignal = this.checkSellSignal(
      market,
      currentPrice,
      reversalProb,
      priceBelowTarget,
      sellTriggers
    );

    // Get volume quartile
    const volumeQuartile = await this.getVolumeQuartile(market.asset, market.volume);

    return {
      marketId: market.marketId,
      conditionId: market.conditionId,
      asset: market.asset,
      marketType: market.marketType,
      direction: market.direction,
      question: market.question,
      quartile: volumeQuartile,
      currentPrice,
      cryptoPrice,
      targetPrice,
      timeLeft: market.timeLeft,
      reversalProb,
      percentChange,
      timeFactor,
      changeFactor,
      upPrice: market.upPrice,
      downPrice: market.downPrice,
      upBestBid: market.upBestBid,
      upBestAsk: market.upBestAsk,
      downBestBid: market.downBestBid,
      downBestAsk: market.downBestAsk,
      buySignal: buySignal.signal,
      sellSignal: sellSignal.signal,
      buyTriggerName: buySignal.triggerName,
      sellTriggerName: sellSignal.triggerName,
      priceAboveTarget,
      priceBelowTarget,
      outcome: null,
      aiAnalysisSummary: null,
      lastUpdate: Date.now(),
    };
  }

  private static async getVolumeQuartile(asset: string, currentVolume: number): Promise<number> {
    // For now, return quartile 1 as default
    // In production, this would fetch historical volume data and calculate quartiles
    return 1;
  }

  private static extractTargetPrice(question: string): number | null {
    const priceRegex = /\$?([\d,]+(?:\.\d{2})?)/;
    const match = question.match(priceRegex);
    return match ? parseFloat(match[1].replace(/,/g, '')) : null;
  }

  private static calculatePercentChange(currentPrice: number, targetPrice: number | null): number {
    if (!targetPrice || targetPrice === 0) return 0;
    return ((currentPrice - targetPrice) / targetPrice) * 100;
  }

  private static calculateTimeFactor(timeLeft: number, marketType: string): number {
    const timeframeSeconds: Record<string, number> = {
      '5m': 300,
      '15m': 900,
      '1h': 3600,
      '4h': 14400,
    };

    const totalTime = timeframeSeconds[marketType] || 900;
    return timeLeft / totalTime;
  }

  private static calculateChangeFactor(percentChange: number, timeFactor: number): number {
    return Math.abs(percentChange) * (1 - timeFactor);
  }

  private static async calculateReversalProbability(
    market: LiveMarketData,
    cryptoPrice: number,
    targetPrice: number | null,
    historicalData: any,
    percentChange: number,
    timeFactor: number
  ): Promise<number> {
    if (!targetPrice) return 0.5;

    const direction = market.direction;
    const isCorrectDirection = direction === 'UP' ? cryptoPrice > targetPrice : cryptoPrice < targetPrice;

    // Calculate distance factor: closer to target = higher reversal probability
    const distancePercent = Math.abs(percentChange);
    let distanceFactor = 0;

    if (distancePercent < 0.1) {
      distanceFactor = 0.9; // Very close, very high reversal probability
    } else if (distancePercent < 0.5) {
      distanceFactor = 0.7; // Close
    } else if (distancePercent < 1.0) {
      distanceFactor = 0.5; // Moderate distance
    } else if (distancePercent < 2.0) {
      distanceFactor = 0.3; // Far
    } else {
      distanceFactor = 0.1; // Very far, low reversal probability
    }

    // Time decay: less time = harder to reverse (lower probability)
    // More time = easier to reverse (higher probability)
    const timeDecayFactor = timeFactor; // timeFactor is already 0-1 (1 = more time left)

    // Fetch real-time technical indicators (RSI and MACD)
    const { MarketDataService } = await import('./marketData');
    const { TechnicalAnalysis } = await import('./technicalIndicators');

    const candles = await MarketDataService.getRecentCandles(market.asset, '1m', 100);

    let rsi = 50;
    let macdSignal = 0;

    if (candles && candles.length > 20) {
      rsi = TechnicalAnalysis.calculateRSI(candles, 14);
      const macd = TechnicalAnalysis.calculateMACD(candles);
      macdSignal = macd.histogram; // Positive = bullish, Negative = bearish
    }

    // RSI Factor:
    // If direction is UP and price is above target, high RSI (>70) means overbought = higher reversal chance
    // If direction is DOWN and price is below target, low RSI (<30) means oversold = higher reversal chance
    let rsiFactor = 0;
    if (direction === 'UP' && isCorrectDirection) {
      // Price is above target, want to know if it will reverse DOWN
      rsiFactor = rsi > 70 ? 0.8 : rsi > 60 ? 0.5 : 0.2;
    } else if (direction === 'DOWN' && isCorrectDirection) {
      // Price is below target, want to know if it will reverse UP
      rsiFactor = rsi < 30 ? 0.8 : rsi < 40 ? 0.5 : 0.2;
    } else {
      // Price is on wrong side, reversal already likely
      rsiFactor = 0.7;
    }

    // MACD Factor:
    // If histogram is negative and direction is UP (and price is above), bearish signal = higher reversal
    // If histogram is positive and direction is DOWN (and price is below), bullish signal = higher reversal
    let macdFactor = 0;
    if (direction === 'UP' && isCorrectDirection && macdSignal < 0) {
      macdFactor = 0.7; // Bearish MACD, price might reverse down
    } else if (direction === 'DOWN' && isCorrectDirection && macdSignal > 0) {
      macdFactor = 0.7; // Bullish MACD, price might reverse up
    } else if (!isCorrectDirection) {
      macdFactor = 0.6; // Already on wrong side
    } else {
      macdFactor = 0.3; // Favorable momentum
    }

    // Combine all factors with weighted average
    const reversalProb = (
      distanceFactor * 0.35 +      // 35% weight on distance to target
      (1 - timeDecayFactor) * 0.25 + // 25% weight on time left (inverted: less time = higher weight)
      rsiFactor * 0.25 +            // 25% weight on RSI
      macdFactor * 0.15             // 15% weight on MACD
    );

    console.log(`[ReversalProb] ${market.asset} ${market.direction}: dist=${distancePercent.toFixed(3)}% (factor=${distanceFactor.toFixed(2)}), time=${(timeFactor*100).toFixed(0)}%, RSI=${rsi.toFixed(1)} (factor=${rsiFactor.toFixed(2)}), MACD=${macdSignal.toFixed(2)} (factor=${macdFactor.toFixed(2)}) => ${(reversalProb*100).toFixed(1)}%`);

    return Math.max(0, Math.min(1, reversalProb));
  }

  private static checkBuySignal(
    market: LiveMarketData,
    currentPrice: number,
    reversalProb: number,
    percentChange: number,
    priceAboveTarget: boolean,
    buyTriggers: BuyTrigger[]
  ): { signal: boolean; triggerName: string | null } {
    for (const trigger of buyTriggers) {
      const triggerAssets = trigger.assets ?? [];
      const triggerMarketTypes = trigger.market_types ?? [];

      if (!triggerAssets.includes(market.asset)) continue;
      if (!triggerMarketTypes.includes(market.marketType)) continue;

      if (trigger.time_left_min !== undefined && market.timeLeft < trigger.time_left_min) continue;
      if (trigger.time_left_max !== undefined && market.timeLeft > trigger.time_left_max) continue;

      if (trigger.price_min !== undefined && currentPrice < trigger.price_min) continue;
      if (trigger.price_max !== undefined && currentPrice > trigger.price_max) continue;

      if (trigger.rev_prob_max !== undefined && reversalProb > trigger.rev_prob_max) continue;

      if (trigger.pct_change_min !== undefined && Math.abs(percentChange) < trigger.pct_change_min) continue;

      if (trigger.require_price_above_target && !priceAboveTarget) continue;

      return { signal: true, triggerName: trigger.name ?? null };
    }

    return { signal: false, triggerName: null };
  }

  private static checkSellSignal(
    market: LiveMarketData,
    currentPrice: number,
    reversalProb: number,
    priceBelowTarget: boolean,
    sellTriggers: SellTrigger[]
  ): { signal: boolean; triggerName: string | null } {
    for (const trigger of sellTriggers) {
      const triggerAssets = trigger.assets ?? [];
      const triggerMarketTypes = trigger.market_types ?? [];

      if (!triggerAssets.includes(market.asset)) continue;
      if (!triggerMarketTypes.includes(market.marketType)) continue;

      if (trigger.time_left_min !== undefined && market.timeLeft < trigger.time_left_min) continue;

      if (trigger.rev_prob_min !== undefined && reversalProb < trigger.rev_prob_min) continue;

      if (trigger.require_price_below_target && !priceBelowTarget) continue;

      if (trigger.stop_loss_cents !== undefined) {
        const currentPriceCents = currentPrice;
        if (currentPriceCents < trigger.stop_loss_cents) {
          return { signal: true, triggerName: trigger.name ?? null };
        }
      }

      return { signal: true, triggerName: trigger.name ?? null };
    }

    return { signal: false, triggerName: null };
  }
}
