const BINANCE_PROXY = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/binance-proxy`;
const POLYMARKET_API = 'https://clob.polymarket.com';

export interface CryptoPrice {
  asset: string;
  price: number;
  volume24h: number;
  timestamp: number;
}

export interface PolymarketMarket {
  id: string;
  question: string;
  active: boolean;
  closed: boolean;
  endDate: string;
  outcomes: string[];
  outcomePrices: number[];
  volume: number;
}

export class MarketDataService {
  private static cryptoPriceCache: Map<string, CryptoPrice> = new Map();
  private static cacheExpiry: number = 500; // 500ms cache for near real-time prices

  static async getCryptoPrice(asset: string): Promise<CryptoPrice | null> {
    // ZERO CACHING - always fetch fresh for real-time accuracy
    try {
      const symbol = `${asset.toUpperCase()}USDT`;
      // Use ticker/price endpoint for fastest response via proxy
      const endpoint = `/ticker/price?symbol=${symbol}`;
      const response = await fetch(`${BINANCE_PROXY}?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: {
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
      });

      if (!response.ok) {
        console.error(`Failed to fetch ${asset} price:`, response.statusText);
        // Try to return cached as absolute fallback
        const cached = this.cryptoPriceCache.get(asset);
        return cached || null;
      }

      const data = await response.json();

      const price: CryptoPrice = {
        asset,
        price: parseFloat(data.price),
        volume24h: 0, // Skip volume for speed
        timestamp: Date.now(),
      };

      // Update cache but never use it unless API fails
      this.cryptoPriceCache.set(asset, price);
      return price;
    } catch (error) {
      console.error(`Error fetching ${asset} price:`, error);
      // Return cached as fallback
      return this.cryptoPriceCache.get(asset) || null;
    }
  }

  static async getHistoricalPrice(asset: string, timestamp: number): Promise<number | null> {
    try {
      const symbol = `${asset.toUpperCase()}USDT`;

      // Binance klines: Get 1-minute candle at specific timestamp
      // startTime should be the market start timestamp
      // endTime should be slightly after to get the exact candle
      const startTime = timestamp;
      const endTime = timestamp + 60000; // +1 minute

      const endpoint = `/klines?symbol=${symbol}&interval=1m&startTime=${startTime}&endTime=${endTime}&limit=1`;
      const response = await fetch(`${BINANCE_PROXY}?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: {
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
      });

      if (!response.ok) {
        console.error(`Failed to fetch historical price for ${asset} at ${new Date(timestamp).toISOString()}`);
        return null;
      }

      const data = await response.json();

      if (data && data.length > 0) {
        // Kline format: [openTime, open, high, low, close, volume, ...]
        // Use the opening price of that minute
        const openPrice = parseFloat(data[0][1]);
        console.log(`[MarketData] Historical ${asset} price at ${new Date(timestamp).toLocaleString()}: $${openPrice.toFixed(2)}`);
        return openPrice;
      }

      return null;
    } catch (error) {
      console.error(`Error fetching historical price for ${asset}:`, error);
      return null;
    }
  }

  static async getRecentCandles(asset: string, interval: string = '1m', limit: number = 100): Promise<any[]> {
    try {
      const symbol = `${asset.toUpperCase()}USDT`;
      const endpoint = `/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
      const response = await fetch(`${BINANCE_PROXY}?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: {
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
      });

      if (!response.ok) {
        console.error(`Failed to fetch ${asset} candles:`, response.statusText);
        return [];
      }

      const data = await response.json();
      return data.map((candle: any[]) => ({
        timestamp: candle[0],
        open: parseFloat(candle[1]),
        high: parseFloat(candle[2]),
        low: parseFloat(candle[3]),
        close: parseFloat(candle[4]),
        volume: parseFloat(candle[5])
      }));
    } catch (error) {
      console.error(`Error fetching ${asset} candles:`, error);
      return [];
    }
  }

  static async getVolumeQuartile(asset: string): Promise<number> {
    const priceData = await this.getCryptoPrice(asset);
    if (!priceData) return 2;

    const volume = priceData.volume24h;

    if (volume < 10000) return 1;
    if (volume < 50000) return 2;
    if (volume < 100000) return 3;
    return 4;
  }

  static parseCryptoMarket(question: string): {
    asset: string | null;
    marketType: string | null;
    targetPrice: number | null;
    direction: 'UP' | 'DOWN' | null;
  } {
    const assetRegex = /(Bitcoin|BTC|Ethereum|ETH|Solana|SOL|Ripple|XRP)/i;
    const typeRegex = /(5M|15M|1H|4H)/i;
    const priceRegex = /\$?([\d,]+(?:\.\d{2})?)/;
    const directionRegex = /(Up|Down)/i;

    const assetMatch = question.match(assetRegex);
    const typeMatch = question.match(typeRegex);
    const priceMatch = question.match(priceRegex);
    const directionMatch = question.match(directionRegex);

    let asset: string | null = null;
    if (assetMatch) {
      const matched = assetMatch[0].toUpperCase();
      if (matched.includes('BTC') || matched.includes('BITCOIN')) asset = 'BTC';
      else if (matched.includes('ETH') || matched.includes('ETHEREUM')) asset = 'ETH';
      else if (matched.includes('SOL') || matched.includes('SOLANA')) asset = 'SOL';
      else if (matched.includes('XRP') || matched.includes('RIPPLE')) asset = 'XRP';
    }

    const marketType = typeMatch ? typeMatch[0].toLowerCase() : null;
    const targetPrice = priceMatch ? parseFloat(priceMatch[1].replace(/,/g, '')) : null;
    const direction = directionMatch ? (directionMatch[0].toUpperCase() as 'UP' | 'DOWN') : null;

    return { asset, marketType, targetPrice, direction };
  }

  static calculateTimeLeft(endDate: string): number {
    const now = new Date().getTime();
    const end = new Date(endDate).getTime();
    const diff = end - now;
    return Math.max(0, Math.floor(diff / 1000));
  }

  static generateMockMarkets(): any[] {
    const now = new Date();
    const markets = [];
    const assets = ['BTC', 'ETH', 'SOL', 'XRP'];
    const types = ['5m', '15m', '1h'];
    const directions = ['Up', 'Down'];

    for (const asset of assets) {
      for (const type of types) {
        for (const direction of directions) {
          const endTime = new Date(now.getTime() + Math.random() * 60 * 60 * 1000);
          const targetPrice = asset === 'BTC' ? 94000 : asset === 'ETH' ? 3500 : asset === 'SOL' ? 180 : 2.5;

          markets.push({
            id: `${asset}-${type}-${direction}-${Date.now()}-${Math.random()}`,
            question: `${asset === 'BTC' ? 'Bitcoin' : asset === 'ETH' ? 'Ethereum' : asset === 'SOL' ? 'Solana' : 'Ripple'} ${direction} or Down - ${endTime.toLocaleTimeString()}`,
            active: true,
            closed: false,
            endDate: endTime.toISOString(),
            outcomes: ['Yes', 'No'],
            outcomePrices: [Math.random() * 50 + 25, Math.random() * 50 + 25],
            volume: Math.random() * 10000,
            asset,
            marketType: type,
            targetPrice,
            direction: direction.toUpperCase(),
          });
        }
      }
    }

    return markets;
  }
}
