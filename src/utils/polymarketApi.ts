import { MarketDataService } from './marketData';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const PROXY_URL = `${SUPABASE_URL}/functions/v1/polymarket-proxy`;

export interface PolymarketCondition {
  id: string;
  question_id: string;
  question: string;
  end_date_iso: string;
  game_start_time: string;
  resolved: boolean;
  resolving: boolean;
  resolution: string | null;
  market_slug: string;
  outcomes: string[];
}

export interface PolymarketMarket {
  condition_id: string;
  question: string;
  question_id: string;
  tokens: Array<{
    token_id: string;
    outcome: string;
    price: number;
    winner: boolean;
  }>;
  volume: string;
  active: boolean;
  closed: boolean;
  accepting_orders: boolean;
  end_date_iso: string;
  game_start_time: string;
  event_start_time?: string;
  seconds_delay: number;
  enable_order_book: boolean;
  neg_risk: boolean;
  neg_risk_market_id: string | null;
  neg_risk_request_id: string | null;
  best_bid?: number;
  best_ask?: number;
  description?: string;
  metadata?: any;
  slug?: string;
  [key: string]: any;
}

export interface PolymarketOrderBook {
  market: string;
  asset_id: string;
  bids: Array<{ price: string; size: string }>;
  asks: Array<{ price: string; size: string }>;
  timestamp: number;
}

export interface LiveMarketData {
  marketId: string;
  conditionId: string;
  question: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  endDate: string;
  timeLeft: number;
  active: boolean;
  upTokenId: string;
  downTokenId: string;
  upPrice: number;
  downPrice: number;
  upBestBid: number;
  upBestAsk: number;
  downBestBid: number;
  downBestAsk: number;
  volume: number;
  targetPrice?: number;
  currentCryptoPrice?: number;
  priceToBeat?: number;
}

export class PolymarketApiService {
  static async searchMarkets(query: string = '', eventSlug?: string, tag?: string, tagId?: string): Promise<PolymarketMarket[]> {
    try {
      const params = new URLSearchParams({
        endpoint: 'markets',
        active: 'true',
        closed: 'false',
        limit: '100',
      });

      if (query) {
        params.append('search', query);
      }
      if (eventSlug) {
        params.append('event_slug', eventSlug);
      }
      if (tag) {
        params.append('tag', tag);
      }
      if (tagId) {
        params.append('tag_id', tagId);
      }

      const url = `${PROXY_URL}?${params.toString()}`;
      console.log('[Polymarket] Fetching markets from URL:', url);

      const response = await fetch(url);

      if (!response.ok) {
        console.error('Failed to fetch markets:', response.statusText);
        return [];
      }

      const data = await response.json();
      return Array.isArray(data) ? data : [];
    } catch (error) {
      console.error('Error searching markets:', error);
      return [];
    }
  }

  private static getPolymarketSlug(asset: string, intervalMinutes: number): string {
    // 1h markets use a special format with ET timezone
    if (intervalMinutes === 60) {
      return this.getHourlySlug(asset);
    }

    if (intervalMinutes === 240) {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const intervalSeconds = 4 * 60 * 60;
      const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
      return `${asset.toLowerCase()}-updown-4h-${timestamp}`;
    }

    // 5m, 15m use simple timestamp-based format
    const nowSeconds = Math.floor(Date.now() / 1000);
    const intervalSeconds = intervalMinutes * 60;
    const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;

    if (intervalMinutes === 5) {
      return `${asset.toLowerCase()}-updown-5m-${timestamp}`;
    } else if (intervalMinutes === 15) {
      return `${asset.toLowerCase()}-updown-15m-${timestamp}`;
    }

    return `${asset.toLowerCase()}-updown-${intervalMinutes}m-${timestamp}`;
  }

  private static getHourlySlug(asset: string, targetDate: Date = new Date()): string {
    // Force Eastern Time timezone
    const tz = 'America/New_York';

    // Extract month, day, hour, and am/pm in ET
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      hour12: true
    });

    const parts = formatter.formatToParts(targetDate);

    let month = '', day = '', year = '', hour = '', ampm = '';
    for (const part of parts) {
      if (part.type === 'month') month = part.value.toLowerCase();
      if (part.type === 'day') day = part.value;
      if (part.type === 'year') year = part.value;
      if (part.type === 'hour') hour = part.value;
      if (part.type === 'dayPeriod') ampm = part.value.toLowerCase();
    }

    // Map asset codes to full names
    const assetNames: Record<string, string> = {
      'btc': 'bitcoin',
      'eth': 'ethereum',
      'sol': 'solana',
      'xrp': 'xrp'
    };

    const assetName = assetNames[asset.toLowerCase()] || asset.toLowerCase();

    return `${assetName}-up-or-down-${month}-${day}-${year}-${hour}${ampm}-et`;
  }

  static async getActiveMarkets(): Promise<PolymarketMarket[]> {
    try {
      console.log('[Polymarket] 🔍 Fetching ALL active crypto up/down markets...');

      const assets = ['btc', 'eth', 'sol', 'xrp'];
      const intervals = [5, 15, 60, 240];
      const allMarkets: any[] = [];

      // Parallel fetch for speed - fetch current AND next cycle
      const fetchPromises = [];
      for (const asset of assets) {
        for (const interval of intervals) {
          // Fetch current market
          const slug = this.getPolymarketSlug(asset, interval);
          fetchPromises.push(
            (async () => {
              try {
                const params = new URLSearchParams({
                  endpoint: 'events',
                  slug: slug,
                  _t: Date.now().toString() // Cache-busting timestamp
                });

                const url = `${PROXY_URL}?${params.toString()}`;
                const response = await fetch(url, {
                  headers: {
                    'Cache-Control': 'no-cache, no-store, must-revalidate',
                    'Pragma': 'no-cache'
                  }
                });

                if (!response.ok) {
                  return null;
                }

                const eventData = await response.json();
                const event = Array.isArray(eventData) ? eventData[0] : eventData;

                console.log(`[API] Event data for ${slug}:`, {
                  hasEvent: !!event,
                  hasMarkets: event?.markets?.length > 0,
                  marketCount: event?.markets?.length || 0,
                  sampleMarket: event?.markets?.[0] ? {
                    slug: event.markets[0].slug,
                    question: event.markets[0].question,
                    hasTokens: !!event.markets[0].tokens,
                    tokenCount: event.markets[0].tokens?.length || 0,
                    hasClobTokenIds: !!event.markets[0].clobTokenIds,
                    hasOutcomePrices: !!event.markets[0].outcomePrices,
                    outcomePrices: event.markets[0].outcomePrices,
                    hasBestBid: !!event.markets[0].best_bid,
                    bestBid: event.markets[0].best_bid,
                    bestAsk: event.markets[0].best_ask
                  } : null
                });

                if (event && event.markets && event.markets.length > 0) {
                  return event.markets.map((market: any) => {
                    const normalizedMarket = {
                      ...market,
                      slug: slug,
                      asset: asset.toUpperCase(),
                      interval: interval,
                      condition_id: market.conditionId || market.condition_id,
                      question_id: market.questionId || market.question_id,
                      end_date_iso: market.endDate || market.end_date_iso,
                      event_start_time: event.startDate || market.event_start_time,
                      active: market.active !== false,
                      closed: market.closed === true,
                      // CRITICAL: Preserve market-level best bid/ask
                      best_bid: market.bestBid || market.best_bid,
                      best_ask: market.bestAsk || market.best_ask,
                      bestBid: market.bestBid || market.best_bid,
                      bestAsk: market.bestAsk || market.best_ask
                    };

                    ['clobTokenIds', 'outcomes', 'outcomePrices'].forEach(field => {
                      if (typeof normalizedMarket[field] === 'string') {
                        try {
                          normalizedMarket[field] = JSON.parse(normalizedMarket[field]);
                        } catch (e) {
                          // ignore
                        }
                      }
                    });

                    if (!normalizedMarket.tokens || normalizedMarket.tokens.length < 2) {
                      if (normalizedMarket.outcomes && Array.isArray(normalizedMarket.outcomes) && normalizedMarket.outcomes.length >= 2) {
                        normalizedMarket.tokens = normalizedMarket.outcomes.map((outcome: string, index: number) => ({
                          outcome,
                          token_id: normalizedMarket.clobTokenIds?.[index] || `${normalizedMarket.condition_id}_${index}`,
                          price: normalizedMarket.outcomePrices?.[index] ? parseFloat(normalizedMarket.outcomePrices[index]) : 0.5,
                          winner: false
                        }));
                      } else if (normalizedMarket.clobTokenIds && Array.isArray(normalizedMarket.clobTokenIds) && normalizedMarket.clobTokenIds.length >= 2) {
                        normalizedMarket.tokens = normalizedMarket.clobTokenIds.map((tokenId: string, index: number) => ({
                          outcome: index === 0 ? 'Yes' : 'No',
                          token_id: tokenId,
                          price: normalizedMarket.outcomePrices?.[index] ? parseFloat(normalizedMarket.outcomePrices[index]) : 0.5,
                          winner: false
                        }));
                      }
                    }

                    return normalizedMarket;
                  }).filter((m: any) => m.active && !m.closed);
                }
                return null;
              } catch (error) {
                return null;
              }
            })()
          );

          // For 1h markets, also fetch next hour
          if (interval === 60) {
            const nextHour = new Date(Date.now() + 60 * 60 * 1000);
            const nextSlug = this.getHourlySlug(asset, nextHour);
            fetchPromises.push(
              (async () => {
                try {
                  const params = new URLSearchParams({
                    endpoint: 'events',
                    slug: nextSlug,
                    _t: Date.now().toString() // Cache-busting
                  });

                  const url = `${PROXY_URL}?${params.toString()}`;
                  const response = await fetch(url, {
                    headers: {
                      'Cache-Control': 'no-cache, no-store, must-revalidate',
                      'Pragma': 'no-cache'
                    }
                  });

                  if (!response.ok) return null;

                  const eventData = await response.json();
                  const event = Array.isArray(eventData) ? eventData[0] : eventData;

                  if (event && event.markets && event.markets.length > 0) {
                    return event.markets.map((market: any) => {
                      const normalizedMarket = {
                        ...market,
                        // CRITICAL: Preserve market-level best bid/ask
                        best_bid: market.bestBid || market.best_bid,
                        best_ask: market.bestAsk || market.best_ask,
                        bestBid: market.bestBid || market.best_bid,
                        bestAsk: market.bestAsk || market.best_ask,
                        slug: nextSlug,
                        asset: asset.toUpperCase(),
                        interval: interval,
                        condition_id: market.conditionId || market.condition_id,
                        question_id: market.questionId || market.question_id,
                        end_date_iso: market.endDate || market.end_date_iso,
                        event_start_time: event.startDate || market.event_start_time,
                        active: market.active !== false,
                        closed: market.closed === true
                      };

                      ['clobTokenIds', 'outcomes', 'outcomePrices'].forEach(field => {
                        if (typeof normalizedMarket[field] === 'string') {
                          try {
                            normalizedMarket[field] = JSON.parse(normalizedMarket[field]);
                          } catch (e) { }
                        }
                      });

                      if (!normalizedMarket.tokens || normalizedMarket.tokens.length < 2) {
                        if (normalizedMarket.outcomes && Array.isArray(normalizedMarket.outcomes) && normalizedMarket.outcomes.length >= 2) {
                          normalizedMarket.tokens = normalizedMarket.outcomes.map((outcome: string, index: number) => ({
                            outcome,
                            token_id: normalizedMarket.clobTokenIds?.[index] || `${normalizedMarket.condition_id}_${index}`,
                            price: normalizedMarket.outcomePrices?.[index] ? parseFloat(normalizedMarket.outcomePrices[index]) : 0.5,
                            winner: false
                          }));
                        } else if (normalizedMarket.clobTokenIds && Array.isArray(normalizedMarket.clobTokenIds) && normalizedMarket.clobTokenIds.length >= 2) {
                          normalizedMarket.tokens = normalizedMarket.clobTokenIds.map((tokenId: string, index: number) => ({
                            outcome: index === 0 ? 'Yes' : 'No',
                            token_id: tokenId,
                            price: normalizedMarket.outcomePrices?.[index] ? parseFloat(normalizedMarket.outcomePrices[index]) : 0.5,
                            winner: false
                          }));
                        }
                      }

                      return normalizedMarket;
                    }).filter((m: any) => m.active && !m.closed);
                  }
                  return null;
                } catch (error) {
                  return null;
                }
              })()
            );
          }
        }
      }

      // Wait for all fetches to complete
      const results = await Promise.all(fetchPromises);

      // Flatten and filter out nulls
      for (const result of results) {
        if (result && Array.isArray(result)) {
          allMarkets.push(...result);
        } else if (result) {
          allMarkets.push(result);
        }
      }

      console.log(`[Polymarket] ✅ Found ${allMarkets.length} active crypto up/down markets`);
      return allMarkets;
    } catch (error) {
      console.error('[Polymarket] Error fetching markets:', error);
      return [];
    }
  }

  static async getMarketBySlug(slug: string): Promise<PolymarketMarket | null> {
    try {
      const params = new URLSearchParams({
        endpoint: 'market-by-slug',
        slug: slug,
      });

      const url = `${PROXY_URL}?${params.toString()}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        },
      });

      if (!response.ok) {
        return null;
      }

      const data = await response.json();

      if (data && !data.slug) {
        data.slug = slug;
      }

      // Normalize field names
      if (data) {
        if (data.endDate && !data.end_date_iso) data.end_date_iso = data.endDate;
        if (data.conditionId && !data.condition_id) data.condition_id = data.conditionId;
        if (data.questionId && !data.question_id) data.question_id = data.questionId;

        // Parse JSON strings
        ['clobTokenIds', 'outcomes', 'outcomePrices'].forEach(field => {
          if (typeof data[field] === 'string') {
            try {
              data[field] = JSON.parse(data[field]);
            } catch (e) {
              // ignore
            }
          }
        });

        // Synthesize tokens
        if (data && (!data.tokens || data.tokens.length < 2)) {
          if (data.outcomes && Array.isArray(data.outcomes) && data.outcomes.length >= 2) {
            data.tokens = data.outcomes.map((outcome: string, index: number) => ({
              outcome,
              token_id: data.clobTokenIds?.[index] || `${data.condition_id}_${index}`,
              price: data.outcomePrices?.[index] ? parseFloat(data.outcomePrices[index]) : 0.5,
              winner: false
            }));
          } else if (data.clobTokenIds && Array.isArray(data.clobTokenIds) && data.clobTokenIds.length >= 2) {
            data.tokens = data.clobTokenIds.map((tokenId: string, index: number) => ({
              outcome: index === 0 ? 'Yes' : 'No',
              token_id: tokenId,
              price: 0.5,
              winner: false
            }));
          }
        }
      }

      return data;
    } catch (error) {
      console.error(`Error fetching market ${slug}:`, error);
      return null;
    }
  }

  static async getOrderBook(tokenId: string): Promise<PolymarketOrderBook | null> {
    try {
      const params = new URLSearchParams({
        endpoint: 'orderbook',
        token_id: tokenId,
        _t: Date.now().toString() // Cache-busting timestamp
      });

      const url = `${PROXY_URL}?${params.toString()}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache'
        },
      });

      if (!response.ok) {
        console.warn(`Failed to fetch order book for ${tokenId}`);
        return null;
      }

      return await response.json();
    } catch (error) {
      console.error(`Error fetching order book for ${tokenId}:`, error);
      return null;
    }
  }

  static parseMarketQuestion(question: string): {
    asset: string | null;
    marketType: string | null;
    direction: 'UP' | 'DOWN' | null;
  } {
    const text = (question || '').toLowerCase();

    // Extract asset
    let asset: string | null = null;
    if (text.includes('bitcoin') || text.includes('btc')) asset = 'BTC';
    else if (text.includes('ethereum') || text.includes('eth')) asset = 'ETH';
    else if (text.includes('solana') || text.includes('sol')) asset = 'SOL';
    else if (text.includes('xrp') || text.includes('ripple')) asset = 'XRP';

    // Extract market type (timeframe)
    let marketType: string | null = null;
    if (text.includes('5 min') || text.includes('5min')) marketType = '5m';
    else if (text.includes('15 min') || text.includes('15min')) marketType = '15m';
    else if (text.includes('1 hour') || text.includes('hourly') || text.includes('1hr')) marketType = '1h';
    else if (text.includes('4 hour') || text.includes('4hr')) marketType = '4h';

    return { asset, marketType, direction: null };
  }

  private static cryptoPriceStartCache: Map<string, number> = new Map();
  private static lastCycleClearTime: Map<string, number> = new Map();

  private static getNewYorkOffsetMinutes(date: Date): number {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      timeZoneName: 'shortOffset',
      hour: '2-digit',
      minute: '2-digit',
    });
    const offsetPart = formatter
      .formatToParts(date)
      .find((part) => part.type === 'timeZoneName')
      ?.value;

    const match = String(offsetPart || '').match(/GMT([+-]\d{1,2})(?::?(\d{2}))?/i);
    if (!match) {
      return -300;
    }

    const hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2] || '0', 10);
    return hours * 60 + (hours >= 0 ? minutes : -minutes);
  }

  private static extractStartTimestampFromSlug(slug: string, interval?: number): number | null {
    // For 1h markets: bitcoin-up-or-down-march-15-2026-11am-et
    if (slug.includes('-up-or-down-')) {
      // Parse the ET time from slug
      const match = slug.match(/-(january|february|march|april|may|june|july|august|september|october|november|december)-(\d+)(?:-(\d{4}))?-(\d+)(am|pm)-et$/i);
      if (match) {
        const monthName = match[1];
        const day = parseInt(match[2], 10);
        const year = parseInt(match[3] || String(new Date().getFullYear()), 10);
        let hour = parseInt(match[4], 10);
        const ampm = match[5].toLowerCase();

        // Convert to 24-hour format
        if (ampm === 'pm' && hour !== 12) hour += 12;
        if (ampm === 'am' && hour === 12) hour = 0;

        // Month mapping
        const months: Record<string, number> = {
          january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
          july: 6, august: 7, september: 8, october: 9, november: 10, december: 11
        };

        const month = months[monthName.toLowerCase()];
        const localTimeAsUtc = Date.UTC(year, month, day, hour, 0, 0);
        const offsetMinutes = this.getNewYorkOffsetMinutes(new Date(localTimeAsUtc));
        return localTimeAsUtc - (offsetMinutes * 60 * 1000);
      }
    }

    // For 5m, 15m, 4h: btc-updown-15m-1709582400
    const match = slug.match(/-(\d+)$/);
    if (match) {
      return parseInt(match[1], 10) * 1000; // Convert to milliseconds
    }

    return null;
  }

  static async getLiveMarkets(): Promise<LiveMarketData[]> {
    const markets = await this.getActiveMarkets();
    console.log(`[LiveMarket] 🔍 Processing ${markets.length} markets from API...`);

    // Clear price cache for markets that have started a new cycle
    const now = Date.now();
    for (const market of markets) {
      if (!market.asset || !market.interval) continue;

      const cycleKey = `${market.asset}-${market.interval}`;
      const intervalMs = market.interval * 60 * 1000;
      const currentCycleStart = Math.floor(now / intervalMs) * intervalMs;

      // Check if we've entered a new cycle since last check
      const lastClear = this.lastCycleClearTime.get(cycleKey) || 0;
      if (currentCycleStart > lastClear) {
        // New cycle detected! Clear cached start price
        const startKey = `start-${market.condition_id}`;
        if (this.cryptoPriceStartCache.has(startKey)) {
          console.log(`[LiveMarket] 🔄 NEW CYCLE for ${market.asset} ${market.interval}m - Clearing cached price`);
          this.cryptoPriceStartCache.delete(startKey);
        }
        this.lastCycleClearTime.set(cycleKey, currentCycleStart);
      }
    }

    // Pre-fetch all crypto prices in parallel for speed
    const uniqueAssets = [...new Set(markets.map(m => m.asset).filter(Boolean))];
    const pricePromises = uniqueAssets.map(asset =>
      MarketDataService.getCryptoPrice(asset).then(data => ({ asset, data }))
    );
    const priceResults = await Promise.all(pricePromises);
    const priceMap = new Map(priceResults.map(r => [r.asset, r.data?.price || 0]));

    console.log(`[LiveMarket] 💰 Current Prices:`, Object.fromEntries(priceMap));

    const liveData: LiveMarketData[] = [];

    for (const market of markets) {
      // Use pre-parsed asset and interval from getActiveMarkets
      let asset = market.asset;
      let marketType: string | null = null;

      // Map interval to marketType format (5m, 15m, 1h, 4h)
      if (market.interval) {
        if (market.interval === 5) marketType = '5m';
        else if (market.interval === 15) marketType = '15m';
        else if (market.interval === 60) marketType = '1h';
        else if (market.interval === 240) marketType = '4h';
        else marketType = `${market.interval}m`;
      }

      // Fallback to parsing if not available
      if (!asset || !marketType) {
        const parsed = this.parseMarketQuestion(market.question || market.slug || '');
        asset = parsed.asset;
        marketType = parsed.marketType;
      }

      if (!asset || !marketType) {
        console.log(`[LiveMarket] ❌ SKIP - Can't parse: ${market.question}`);
        continue;
      }

      // VERIFY market is current/active
      const marketEndTime = new Date(market.end_date_iso || market.endDate).getTime();
      const marketStartTime = market.event_start_time ? new Date(market.event_start_time).getTime() : 0;
      const nowTime = Date.now();

      if (marketEndTime < nowTime) {
        console.log(`[LiveMarket] ⏰ SKIP - Market ended ${Math.floor((nowTime - marketEndTime) / 1000)}s ago: ${market.question}`);
        continue;
      }

      if (marketStartTime > nowTime + 60000) {
        console.log(`[LiveMarket] ⏰ SKIP - Market starts in future: ${market.question}`);
        continue;
      }

      if (!market.tokens || market.tokens.length < 2) {
        console.log(`[LiveMarket] ❌ SKIP - No tokens: ${market.question}`);
        continue;
      }

      const yesToken = market.tokens[0];
      const noToken = market.tokens[1];

      if (!yesToken?.token_id || !noToken?.token_id) {
        console.log(`[LiveMarket] ❌ SKIP - Invalid tokens: ${market.question}`);
        continue;
      }

      // Fetch orderbook in parallel
      const [yesOrderBook, noOrderBook] = await Promise.all([
        this.getOrderBook(yesToken.token_id),
        this.getOrderBook(noToken.token_id)
      ]);

      console.log(`📚 Order books for ${asset}:`, {
        yesToken: yesToken.token_id,
        noToken: noToken.token_id,
        yesOrderBook: yesOrderBook ? { bids: yesOrderBook.bids?.length || 0, asks: yesOrderBook.asks?.length || 0 } : 'null',
        noOrderBook: noOrderBook ? { bids: noOrderBook.bids?.length || 0, asks: noOrderBook.asks?.length || 0 } : 'null'
      });

      // Log ALL market bid/ask related fields
      console.log(`🔍 MARKET OBJECT INSPECTION for ${asset} ${marketType}:`, {
        best_bid: market.best_bid,
        bestBid: market.bestBid,
        best_ask: market.best_ask,
        bestAsk: market.bestAsk,
        spread: market.spread,
        outcomePrices: market.outcomePrices,
        outcome_prices: market.outcome_prices
      });

      // Get best bid/ask with multiple fallbacks
      let yesBestBid = market.best_bid || market.bestBid || 0;
      let yesBestAsk = market.best_ask || market.bestAsk || 0;

      console.log(`📊 Initial bid/ask from market:`, { yesBestBid, yesBestAsk });

      if (yesBestBid === 0 && yesOrderBook && Array.isArray(yesOrderBook.bids) && yesOrderBook.bids.length > 0) {
        yesBestBid = parseFloat(yesOrderBook.bids[0].price);
        console.log(`📊 Using orderbook bid: ${yesBestBid}`);
      }
      if (yesBestAsk === 0 && yesOrderBook && Array.isArray(yesOrderBook.asks) && yesOrderBook.asks.length > 0) {
        yesBestAsk = parseFloat(yesOrderBook.asks[0].price);
        console.log(`📊 Using orderbook ask: ${yesBestAsk}`);
      }

      // Final fallback: use token price with spread
      if (yesBestBid === 0 && yesBestAsk === 0) {
        const price = yesToken.price || 0.5;
        console.log(`⚠️ FALLBACK to token price: ${price} (from yesToken.price=${yesToken.price})`);
        yesBestBid = price - 0.01;
        yesBestAsk = price + 0.01;
      }

      console.log(`✅ Final bid/ask:`, { yesBestBid, yesBestAsk });

      const noBestBid = 1 - yesBestAsk;
      const noBestAsk = 1 - yesBestBid;

      const yesMidPrice = (yesBestBid + yesBestAsk) / 2;
      const noMidPrice = (noBestBid + noBestAsk) / 2;

      // Time remaining - ZERO caching
      const now = Date.now();
      const endTimeStr = market.end_date_iso || market.endDate || market.endDateIso;
      const endTime = new Date(endTimeStr).getTime();
      const timeLeft = Math.max(0, Math.floor((endTime - now) / 1000));
      const isActive = market.active && !market.closed && timeLeft > 0;

      // Get LIVE crypto price from pre-fetched map
      const currentCryptoPrice = priceMap.get(asset) || 0;

      // Price to Beat - get historical price at market start time
      const startKey = `start-${market.condition_id}`;
      let priceToBeat = currentCryptoPrice;

      if (!this.cryptoPriceStartCache.has(startKey)) {
        // Use market's event_start_time if available, otherwise extract from slug
        let startTimestamp: number | null = null;

        if (market.event_start_time) {
          startTimestamp = new Date(market.event_start_time).getTime();
        } else {
          startTimestamp = this.extractStartTimestampFromSlug(market.slug ?? '', market.interval);
        }

        if (startTimestamp) {
          // Fetch historical price at the EXACT market start time
          try {
            const historicalPrice = await MarketDataService.getHistoricalPrice(asset, startTimestamp);
            if (historicalPrice && historicalPrice > 0) {
              priceToBeat = historicalPrice;
              this.cryptoPriceStartCache.set(startKey, priceToBeat);
              console.log(`[LiveMarket] 📊 ${asset} ${marketType} start price at ${new Date(startTimestamp).toLocaleString()}: $${priceToBeat.toFixed(2)}`);
            } else {
              // Fallback to current price if historical fetch fails
              priceToBeat = currentCryptoPrice;
              this.cryptoPriceStartCache.set(startKey, priceToBeat);
            }
          } catch (error) {
            console.error(`[LiveMarket] Failed to fetch historical price for ${asset}:`, error);
            priceToBeat = currentCryptoPrice;
            this.cryptoPriceStartCache.set(startKey, priceToBeat);
          }
        } else {
          // No timestamp available, use current price
          this.cryptoPriceStartCache.set(startKey, currentCryptoPrice);
          priceToBeat = currentCryptoPrice;
        }
      } else {
        // Use cached start price
        priceToBeat = this.cryptoPriceStartCache.get(startKey)!;
      }

      console.log(`[LiveMarket] 📊 ${asset} ${marketType}:`);
      console.log(`  ├─ Slug: ${market.slug}`);
      console.log(`  ├─ Condition ID: ${market.condition_id}`);
      console.log(`  ├─ Start Time: ${market.event_start_time ? new Date(market.event_start_time).toLocaleString() : 'N/A'}`);
      console.log(`  ├─ End Time: ${new Date(endTimeStr).toLocaleString()}`);
      console.log(`  ├─ Time Left: ${Math.floor(timeLeft/60)}m ${timeLeft%60}s`);
      console.log(`  ├─ Current Price: $${currentCryptoPrice.toFixed(2)}`);
      console.log(`  ├─ Price to Beat: $${priceToBeat.toFixed(2)}`);
      console.log(`  ├─ UP Price: ${(yesMidPrice*100).toFixed(2)}¢ (bid=${(yesBestBid*100).toFixed(2)}¢, ask=${(yesBestAsk*100).toFixed(2)}¢)`);
      console.log(`  └─ DOWN Price: ${(noMidPrice*100).toFixed(2)}¢ (bid=${(noBestBid*100).toFixed(2)}¢, ask=${(noBestAsk*100).toFixed(2)}¢)`);

      // Create TWO entries - one for UP, one for DOWN
      const directions: ('UP' | 'DOWN')[] = ['UP', 'DOWN'];

      for (const direction of directions) {
        liveData.push({
          marketId: market.neg_risk_market_id || market.condition_id,
          conditionId: market.condition_id,
          question: market.question || market.slug || `${asset} ${direction}`,
          asset: asset,
          marketType: marketType,
          direction,
          endDate: endTimeStr,
          timeLeft,
          active: isActive,
          upTokenId: yesToken.token_id,
          downTokenId: noToken.token_id,
          upPrice: yesMidPrice * 100,
          downPrice: noMidPrice * 100,
          upBestBid: yesBestBid * 100,
          upBestAsk: yesBestAsk * 100,
          downBestBid: noBestBid * 100,
          downBestAsk: noBestAsk * 100,
          volume: parseFloat(market.volume || '0'),
          targetPrice: priceToBeat,
          currentCryptoPrice: currentCryptoPrice,
          priceToBeat: priceToBeat,
        });
      }
    }

    const activeMarkets = liveData.filter(m => m.active);

    const typeDistribution = activeMarkets.reduce((acc, m) => {
      acc[m.marketType] = (acc[m.marketType] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    console.log(`[LiveMarket] ✅ ${activeMarkets.length} active markets`);
    console.log(`[LiveMarket] 📊 Types:`, typeDistribution);

    return activeMarkets;
  }

  static async getLiveMarketDataForCondition(conditionId: string): Promise<any> {
    // Get live market data for a specific condition
    const markets = await this.getLiveMarkets();
    return markets.find(m => m.conditionId === conditionId) || null;
  }

  static async getMarketOutcome(conditionId: string): Promise<'UP' | 'DOWN' | null> {
    try {
      const response = await fetch(`${PROXY_URL}?endpoint=markets&limit=50`);
      if (!response.ok) {
        return null;
      }

      const markets = await response.json();
      if (!Array.isArray(markets)) {
        return null;
      }

      const market = markets.find((item: any) =>
        item.condition_id === conditionId || item.conditionId === conditionId
      );

      if (!market || !Array.isArray(market.tokens)) {
        return null;
      }

      const winner = market.tokens.find((token: any) => token?.winner === true);
      const outcome = String(winner?.outcome || '').toLowerCase();

      if (outcome === 'yes' || outcome === 'up') {
        return 'UP';
      }
      if (outcome === 'no' || outcome === 'down') {
        return 'DOWN';
      }

      return null;
    } catch (error) {
      console.error(`Error fetching outcome for ${conditionId}:`, error);
      return null;
    }
  }

  static async getNextMarketCycles(): Promise<LiveMarketData[]> {
    // Return empty array for now - next cycles are shown in the main list
    return [];
  }
}
