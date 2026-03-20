export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TechnicalIndicators {
  rsi: number;
  macd: { macd: number; signal: number; histogram: number };
  bollingerBands: { upper: number; middle: number; lower: number };
  ema: number;
  sma: number;
  stochastic: { k: number; d: number };
  atr: number;
  obv: number;
  adx: number;
  cci: number;
}

export class TechnicalAnalysis {
  // RSI (Relative Strength Index)
  static calculateRSI(candles: Candle[], period: number = 14): number {
    if (candles.length < period + 1) return 50;

    const changes = [];
    for (let i = 1; i < candles.length; i++) {
      changes.push(candles[i].close - candles[i - 1].close);
    }

    let avgGain = 0;
    let avgLoss = 0;

    for (let i = 0; i < period; i++) {
      if (changes[i] > 0) avgGain += changes[i];
      else avgLoss += Math.abs(changes[i]);
    }

    avgGain /= period;
    avgLoss /= period;

    for (let i = period; i < changes.length; i++) {
      const change = changes[i];
      avgGain = (avgGain * (period - 1) + (change > 0 ? change : 0)) / period;
      avgLoss = (avgLoss * (period - 1) + (change < 0 ? Math.abs(change) : 0)) / period;
    }

    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
  }

  // MACD (Moving Average Convergence Divergence)
  static calculateMACD(candles: Candle[], fastPeriod: number = 12, slowPeriod: number = 26, signalPeriod: number = 9) {
    const emaFast = this.calculateEMA(candles, fastPeriod);
    const emaSlow = this.calculateEMA(candles, slowPeriod);
    const macd = emaFast - emaSlow;

    const macdLine = [macd];
    const signal = macdLine.reduce((a, b) => a + b, 0) / macdLine.length;
    const histogram = macd - signal;

    return { macd, signal, histogram };
  }

  // EMA (Exponential Moving Average)
  static calculateEMA(candles: Candle[], period: number): number {
    if (candles.length === 0) return 0;

    const k = 2 / (period + 1);
    let ema = candles[0].close;

    for (let i = 1; i < candles.length; i++) {
      ema = candles[i].close * k + ema * (1 - k);
    }

    return ema;
  }

  // SMA (Simple Moving Average)
  static calculateSMA(candles: Candle[], period: number): number {
    if (candles.length < period) return candles[candles.length - 1]?.close || 0;

    const sum = candles.slice(-period).reduce((acc, candle) => acc + candle.close, 0);
    return sum / period;
  }

  // Bollinger Bands
  static calculateBollingerBands(candles: Candle[], period: number = 20, stdDev: number = 2) {
    const sma = this.calculateSMA(candles, period);
    const recentCandles = candles.slice(-period);

    const variance = recentCandles.reduce((acc, candle) => {
      return acc + Math.pow(candle.close - sma, 2);
    }, 0) / period;

    const standardDeviation = Math.sqrt(variance);

    return {
      upper: sma + (standardDeviation * stdDev),
      middle: sma,
      lower: sma - (standardDeviation * stdDev)
    };
  }

  // Stochastic Oscillator
  static calculateStochastic(candles: Candle[], period: number = 14, smoothK: number = 3, smoothD: number = 3) {
    if (candles.length < period) return { k: 50, d: 50 };

    const recentCandles = candles.slice(-period);
    const currentClose = candles[candles.length - 1].close;
    const lowestLow = Math.min(...recentCandles.map(c => c.low));
    const highestHigh = Math.max(...recentCandles.map(c => c.high));

    const k = ((currentClose - lowestLow) / (highestHigh - lowestLow)) * 100;
    const d = k; // Simplified

    return { k: isNaN(k) ? 50 : k, d: isNaN(d) ? 50 : d };
  }

  // ATR (Average True Range)
  static calculateATR(candles: Candle[], period: number = 14): number {
    if (candles.length < 2) return 0;

    const trueRanges = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;

      const tr = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      trueRanges.push(tr);
    }

    const recentTR = trueRanges.slice(-period);
    return recentTR.reduce((a, b) => a + b, 0) / recentTR.length;
  }

  // OBV (On-Balance Volume)
  static calculateOBV(candles: Candle[]): number {
    let obv = 0;

    for (let i = 1; i < candles.length; i++) {
      if (candles[i].close > candles[i - 1].close) {
        obv += candles[i].volume;
      } else if (candles[i].close < candles[i - 1].close) {
        obv -= candles[i].volume;
      }
    }

    return obv;
  }

  // ADX (Average Directional Index)
  static calculateADX(candles: Candle[], period: number = 14): number {
    if (candles.length < period + 1) return 25;

    let plusDM = 0;
    let minusDM = 0;
    let tr = 0;

    for (let i = 1; i < candles.length; i++) {
      const highDiff = candles[i].high - candles[i - 1].high;
      const lowDiff = candles[i - 1].low - candles[i].low;

      plusDM += (highDiff > lowDiff && highDiff > 0) ? highDiff : 0;
      minusDM += (lowDiff > highDiff && lowDiff > 0) ? lowDiff : 0;

      const trueRange = Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      );
      tr += trueRange;
    }

    const plusDI = (plusDM / tr) * 100;
    const minusDI = (minusDM / tr) * 100;
    const dx = Math.abs(plusDI - minusDI) / (plusDI + minusDI) * 100;

    return isNaN(dx) ? 25 : dx;
  }

  // CCI (Commodity Channel Index)
  static calculateCCI(candles: Candle[], period: number = 20): number {
    if (candles.length < period) return 0;

    const recentCandles = candles.slice(-period);
    const typicalPrices = recentCandles.map(c => (c.high + c.low + c.close) / 3);
    const sma = typicalPrices.reduce((a, b) => a + b, 0) / period;

    const meanDeviation = typicalPrices.reduce((acc, tp) => {
      return acc + Math.abs(tp - sma);
    }, 0) / period;

    const currentTypicalPrice = typicalPrices[typicalPrices.length - 1];
    const cci = (currentTypicalPrice - sma) / (0.015 * meanDeviation);

    return isNaN(cci) ? 0 : cci;
  }

  // Calculate all indicators for a set of candles
  static calculateAllIndicators(candles: Candle[]): TechnicalIndicators {
    return {
      rsi: this.calculateRSI(candles),
      macd: this.calculateMACD(candles),
      bollingerBands: this.calculateBollingerBands(candles),
      ema: this.calculateEMA(candles, 20),
      sma: this.calculateSMA(candles, 20),
      stochastic: this.calculateStochastic(candles),
      atr: this.calculateATR(candles),
      obv: this.calculateOBV(candles),
      adx: this.calculateADX(candles),
      cci: this.calculateCCI(candles)
    };
  }
}
