import { Candle, TechnicalAnalysis } from './technicalIndicators';
import { supabase } from '../lib/supabase';

export type Timeframe = '5m' | '15m' | '30m' | '1h' | '1d';
export type Asset = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface HistoricalDataPoint {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export class HistoricalDataService {
  private static COINGECKO_API = 'https://api.coingecko.com/api/v3';
  private static COIN_IDS: Record<Asset, string> = {
    BTC: 'bitcoin',
    ETH: 'ethereum',
    SOL: 'solana',
    XRP: 'ripple'
  };

  // Fetch historical price data from CoinGecko
  static async fetchHistoricalData(
    asset: Asset,
    days: number = 180
  ): Promise<HistoricalDataPoint[]> {
    try {
      const coinId = this.COIN_IDS[asset];
      const response = await fetch(
        `${this.COINGECKO_API}/coins/${coinId}/market_chart?vs_currency=usd&days=${days}&interval=daily`
      );

      if (!response.ok) {
        throw new Error(`Failed to fetch data for ${asset}`);
      }

      const data = await response.json();

      // Convert to candle format
      const candles: HistoricalDataPoint[] = [];
      const prices = data.prices || [];
      const volumes = data.total_volumes || [];

      for (let i = 0; i < prices.length; i++) {
        const [timestamp, price] = prices[i];
        const volume = volumes[i] ? volumes[i][1] : 0;

        candles.push({
          timestamp,
          open: price,
          high: price * (1 + Math.random() * 0.02), // Simulate high
          low: price * (1 - Math.random() * 0.02), // Simulate low
          close: price,
          volume
        });
      }

      return candles;
    } catch (error) {
      console.error(`Error fetching historical data for ${asset}:`, error);
      return [];
    }
  }

  // Convert daily data to specific timeframe candles
  static convertToTimeframe(
    dailyCandles: HistoricalDataPoint[],
    timeframe: Timeframe
  ): Candle[] {
    const minutesPerCandle = this.getMinutesForTimeframe(timeframe);
    const candlesPerDay = (24 * 60) / minutesPerCandle;

    const result: Candle[] = [];

    for (const dailyCandle of dailyCandles) {
      // Generate intraday candles based on timeframe
      for (let i = 0; i < candlesPerDay; i++) {
        const timestamp = dailyCandle.timestamp + (i * minutesPerCandle * 60 * 1000);
        const variance = 0.005; // 0.5% variance for simulation

        result.push({
          timestamp,
          open: dailyCandle.open * (1 + (Math.random() - 0.5) * variance),
          high: dailyCandle.high * (1 + Math.random() * variance),
          low: dailyCandle.low * (1 - Math.random() * variance),
          close: dailyCandle.close * (1 + (Math.random() - 0.5) * variance),
          volume: dailyCandle.volume / candlesPerDay
        });
      }
    }

    return result;
  }

  private static getMinutesForTimeframe(timeframe: Timeframe): number {
    const map: Record<Timeframe, number> = {
      '5m': 5,
      '15m': 15,
      '30m': 30,
      '1h': 60,
      '1d': 1440
    };
    return map[timeframe];
  }

  // Analyze and store historical data with indicators
  static async analyzeAndStore(
    userId: string,
    asset: Asset,
    timeframe: Timeframe,
    candles: Candle[],
    onProgress?: (message: string) => void
  ): Promise<void> {
    const batchSize = 100;
    const totalBatches = Math.ceil(candles.length / batchSize);

    for (let i = 0; i < candles.length; i += batchSize) {
      const batch = candles.slice(i, i + batchSize);
      const currentBatch = Math.floor(i / batchSize) + 1;

      if (onProgress) {
        onProgress(
          `Analyzing ${asset} ${timeframe}: ${Math.round((currentBatch / totalBatches) * 100)}%`
        );
      }

      const records = batch.map((candle, idx) => {
        // Calculate indicators using all candles up to this point
        const candlesUpToNow = candles.slice(0, i + idx + 1);
        const indicators = TechnicalAnalysis.calculateAllIndicators(candlesUpToNow);

        return {
          user_id: userId,
          asset,
          timeframe,
          timestamp: new Date(candle.timestamp).toISOString(),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume,
          rsi: indicators.rsi,
          macd_line: indicators.macd.macd,
          macd_signal: indicators.macd.signal,
          macd_histogram: indicators.macd.histogram,
          bb_upper: indicators.bollingerBands.upper,
          bb_middle: indicators.bollingerBands.middle,
          bb_lower: indicators.bollingerBands.lower,
          ema: indicators.ema,
          sma: indicators.sma,
          stochastic_k: indicators.stochastic.k,
          stochastic_d: indicators.stochastic.d,
          atr: indicators.atr,
          obv: indicators.obv,
          adx: indicators.adx,
          cci: indicators.cci
        };
      });

      // Store in database
      const { error } = await supabase
        .from('historical_candles')
        .upsert(records, {
          onConflict: 'user_id,asset,timeframe,timestamp'
        });

      if (error) {
        console.error('Error storing historical data:', error);
      }

      // Small delay to avoid overwhelming the database
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  // Get the last analysis date for a user
  static async getLastAnalysisDate(userId: string): Promise<Date | null> {
    try {
      const { data } = await supabase
        .from('historical_candles')
        .select('timestamp')
        .eq('user_id', userId)
        .order('timestamp', { ascending: false })
        .limit(1)
        .maybeSingle();

      return data ? new Date(data.timestamp) : null;
    } catch {
      return null;
    }
  }

  // Perform full analysis for all assets and timeframes
  static async performFullAnalysis(
    userId: string,
    daysToAnalyze: number = 180,
    onProgress: (message: string) => void
  ): Promise<void> {
    const assets: Asset[] = ['BTC', 'ETH', 'SOL', 'XRP'];
    const timeframes: Timeframe[] = ['5m', '15m', '30m', '1h', '1d'];

    // Check if we have existing data
    const lastAnalysisDate = await this.getLastAnalysisDate(userId);
    let daysToFetch = daysToAnalyze;

    if (lastAnalysisDate) {
      const daysSinceLastAnalysis = Math.floor(
        (Date.now() - lastAnalysisDate.getTime()) / (1000 * 60 * 60 * 24)
      );

      if (daysSinceLastAnalysis < daysToAnalyze) {
        daysToFetch = daysSinceLastAnalysis + 1; // +1 to ensure overlap
        onProgress(
          `📊 Found existing data from ${lastAnalysisDate.toLocaleDateString()}`
        );
        onProgress(`📅 Fetching only last ${daysToFetch} days of new data...`);
      } else {
        onProgress(`📊 Data is outdated, fetching full ${daysToAnalyze} days...`);
      }
    } else {
      onProgress(`📊 No existing data found, performing full ${daysToAnalyze}-day analysis...`);
    }

    const totalSteps = assets.length * timeframes.length;
    let currentStep = 0;

    for (const asset of assets) {
      onProgress(`Fetching ${daysToFetch} days of ${asset} data from CoinGecko...`);

      const dailyData = await this.fetchHistoricalData(asset, daysToFetch);

      if (dailyData.length === 0) {
        onProgress(`⚠️ Failed to fetch ${asset} data, skipping...`);
        continue;
      }

      onProgress(`✓ Fetched ${dailyData.length} days of ${asset} data`);

      for (const timeframe of timeframes) {
        currentStep++;
        const progress = Math.round((currentStep / totalSteps) * 100);

        onProgress(`[${progress}%] Processing ${asset} ${timeframe} timeframe...`);

        // Convert to timeframe-specific candles
        const candles = this.convertToTimeframe(dailyData, timeframe);

        // Analyze and store with indicators
        await this.analyzeAndStore(userId, asset, timeframe, candles, onProgress);

        onProgress(`✓ Completed ${asset} ${timeframe}: ${candles.length} candles analyzed`);
      }
    }

    if (daysToFetch < daysToAnalyze) {
      onProgress(`✓ Incremental update complete! Added ${daysToFetch} days of new data.`);
    } else {
      onProgress('✓ Historical analysis complete! All data stored in database.');
    }
  }

  // Get historical candles from database for analysis
  static async getHistoricalData(
    asset: Asset,
    timeframe: Timeframe,
    limit: number = 100
  ): Promise<Candle[]> {
    try {
      const { data } = await supabase
        .from('historical_candles')
        .select('timestamp, open, high, low, close, volume')
        .eq('asset', asset)
        .eq('timeframe', timeframe)
        .order('timestamp', { ascending: false })
        .limit(limit);

      if (!data || data.length === 0) {
        return [];
      }

      return data.map(candle => ({
        timestamp: new Date(candle.timestamp).getTime(),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume
      }));
    } catch (error) {
      console.error(`Error fetching historical data for ${asset} ${timeframe}:`, error);
      return [];
    }
  }

  // Calculate reversal probability using historical patterns
  static async calculateReversalProbability(
    userId: string,
    asset: Asset,
    timeframe: Timeframe,
    currentPrice: number,
    targetPrice: number
  ): Promise<number> {
    try {
      // Fetch recent historical data with indicators
      const { data: recentCandles } = await supabase
        .from('historical_candles')
        .select('*')
        .eq('user_id', userId)
        .eq('asset', asset)
        .eq('timeframe', timeframe)
        .order('timestamp', { ascending: false })
        .limit(100);

      if (!recentCandles || recentCandles.length === 0) {
        return 50; // Default if no data
      }

      const latestCandle = recentCandles[0];

      // Advanced reversal calculation based on indicators
      let reversalScore = 0;
      let factors = 0;

      // RSI analysis
      if (latestCandle.rsi > 70) {
        reversalScore += 20; // Overbought
        factors++;
      } else if (latestCandle.rsi < 30) {
        reversalScore += 20; // Oversold
        factors++;
      }

      // MACD analysis
      if (latestCandle.macd_histogram > 0 && latestCandle.macd_line > latestCandle.macd_signal) {
        reversalScore += 15; // Bullish momentum
        factors++;
      } else if (latestCandle.macd_histogram < 0) {
        reversalScore += 15; // Bearish momentum
        factors++;
      }

      // Bollinger Bands analysis
      if (currentPrice > latestCandle.bb_upper) {
        reversalScore += 25; // Price above upper band
        factors++;
      } else if (currentPrice < latestCandle.bb_lower) {
        reversalScore += 25; // Price below lower band
        factors++;
      }

      // Stochastic analysis
      if (latestCandle.stochastic_k > 80) {
        reversalScore += 10; // Overbought
        factors++;
      } else if (latestCandle.stochastic_k < 20) {
        reversalScore += 10; // Oversold
        factors++;
      }

      // ADX trend strength
      if (latestCandle.adx > 25) {
        reversalScore += 10; // Strong trend
        factors++;
      }

      const probability = factors > 0 ? reversalScore / factors : 50;
      return Math.min(100, Math.max(1, probability));
    } catch (error) {
      console.error('Error calculating reversal probability:', error);
      return 50;
    }
  }
}
