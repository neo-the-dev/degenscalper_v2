import { timeSync } from './timeSync';

interface WebSocketPriceUpdate {
  asset: string;
  interval: string;
  slug: string;
  midPrice: string;
  bestBid: string;
  bestAsk: string;
  raw: any;
}

interface MarketTokens {
  yesToken: string;
  noToken: string;
  conditionId: string;
  question: string;
  endDate: string;
  eventStartTime?: string;
}

export class PolymarketWebSocketStreamer {
  private ws: WebSocket | null = null;
  private activeTokens: string[] = [];
  private clobWsUrl = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectDelay = 1000;
  private rolloverTimer: NodeJS.Timeout | null = null;
  private isReconnecting = false;
  private lastPriceUpdate: WebSocketPriceUpdate | null = null;
  private pollingTimer: NodeJS.Timeout | null = null;
  private pollingInterval = 1550; // 1.55 seconds for real-time updates (matching server-side polling)

  private assetMap: Record<string, string> = {
    'btc': 'bitcoin',
    'eth': 'ethereum',
    'sol': 'solana',
    'xrp': 'xrp'
  };

  private getETOffsetString(date: Date): string {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      timeZoneName: 'short'
    });

    const parts = formatter.formatToParts(date);
    const tzName = parts.find(p => p.type === 'timeZoneName')?.value || '';

    const isDST = tzName.includes('EDT');
    return isDST ? '-04:00' : '-05:00';
  }

  generateSlug(asset: string, interval: string, targetDate?: Date): string {
    const baseTime = targetDate ? targetDate.getTime() : Date.now();
    const safeTime = baseTime - 60000;
    asset = asset.toLowerCase();

    const safeDate = new Date(safeTime);

    if (interval === '5m' || interval === '15m') {
      const intervalSeconds = interval === '5m' ? 300 : 900;
      const safeTimeSeconds = Math.floor(safeTime / 1000);
      const timestamp = Math.floor(safeTimeSeconds / intervalSeconds) * intervalSeconds;

      return `${asset}-updown-${interval}-${timestamp}`;
    }

    if (interval === '4h') {
      const intervalSeconds = 4 * 3600;
      const offsetSeconds = 3600;

      const safeTimeSeconds = Math.floor(safeTime / 1000);
      const baseTimeAdjusted = safeTimeSeconds - offsetSeconds;
      const timestamp = (Math.floor(baseTimeAdjusted / intervalSeconds) * intervalSeconds) + offsetSeconds;

      return `${asset}-updown-4h-${timestamp}`;
    }

    if (interval === '1h') {
      const fullName = this.assetMap[asset] || asset;

      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        hour12: true
      });

      const parts = formatter.formatToParts(safeDate);

      let month = '', day = '', year = '', hour = '', ampm = '';

      for (const p of parts) {
        if (p.type === 'month') month = p.value.toLowerCase();
        if (p.type === 'day') day = p.value;
        if (p.type === 'year') year = p.value;
        if (p.type === 'hour') hour = parseInt(p.value, 10).toString();
        if (p.type === 'dayPeriod') ampm = p.value.toLowerCase();
      }

      return `${fullName}-up-or-down-${month}-${day}-${year}-${hour}${ampm}-et`;
    }

    throw new Error("Unsupported interval. Use '5m', '15m', '1h', or '4h'.");
  }

  async fetchTokensFromSlug(slug: string): Promise<MarketTokens | null> {
    const timestamp = Date.now();
    const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
    const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

    const params = new URLSearchParams({
      endpoint: 'events',
      slug: slug,
      _t: timestamp.toString()
    });

    const url = `${SUPABASE_URL}/functions/v1/polymarket-proxy?${params.toString()}`;

    try {
      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache'
        }
      });

      if (!response.ok) {
        console.log(`⚠️ Proxy returned ${response.status} for slug: ${slug}`);
        return null;
      }

      const data = await response.json();
      console.log(`📦 Proxy response for ${slug}:`, data);
      console.log(`📦 Data is array: ${Array.isArray(data)}`);
      console.log(`📦 Data length: ${data?.length}`);
      console.log(`📦 First item:`, data?.[0]);
      console.log(`📦 Markets:`, data?.[0]?.markets);
      console.log(`📦 Market count:`, data?.[0]?.markets?.length);

      if (!data || data.length === 0 || !data[0]?.markets || data[0].markets.length === 0) {
        console.log(`❌ Data validation failed for ${slug}`);
        return null;
      }

      const market = data[0].markets[0];
      console.log(`📦 Full market object:`, JSON.stringify(market));
      console.log(`📦 Market question:`, market.question);
      console.log(`📦 Market tokens:`, market.tokens);
      console.log(`📦 Market clobTokenIds:`, market.clobTokenIds);
      console.log(`📦 clobTokenIds type:`, typeof market.clobTokenIds);
      console.log(`📦 clobTokenIds isArray:`, Array.isArray(market.clobTokenIds));

      // Polymarket API returns tokens in clobTokenIds - might be a string or array
      let tokenIds = market.clobTokenIds || market.tokens;

      console.log(`📦 Selected tokenIds:`, tokenIds);
      console.log(`📦 tokenIds type:`, typeof tokenIds);

      // If tokenIds is a string, parse it as JSON
      if (typeof tokenIds === 'string') {
        try {
          tokenIds = JSON.parse(tokenIds);
          console.log(`📦 Parsed tokenIds from JSON:`, tokenIds);
        } catch (e) {
          console.log(`❌ Failed to parse tokenIds as JSON:`, e);
          return null;
        }
      }

      console.log(`📦 tokenIds[0]:`, tokenIds?.[0]);
      console.log(`📦 tokenIds[1]:`, tokenIds?.[1]);

      if (!tokenIds || !Array.isArray(tokenIds) || tokenIds.length < 2) {
        console.log(`❌ Insufficient tokens for ${slug}`, { tokenIds, length: tokenIds?.length });
        return null;
      }

      // For clobTokenIds, the array is [yesToken, noToken]
      const yesToken = tokenIds[0];
      const noToken = tokenIds[1];

      console.log(`📦 Extracted tokens - yesToken:`, yesToken, `type:`, typeof yesToken);
      console.log(`📦 Extracted tokens - noToken:`, noToken, `type:`, typeof noToken);

      // Validate tokens are strings and not empty
      if (!yesToken || !noToken || typeof yesToken !== 'string' || typeof noToken !== 'string') {
        console.log(`❌ Invalid Yes/No tokens for ${slug}`, { yesToken, noToken, tokenIds, types: { yes: typeof yesToken, no: typeof noToken } });
        return null;
      }

      console.log(`✅ Tokens found - Yes: ${yesToken} (type: ${typeof yesToken}), No: ${noToken} (type: ${typeof noToken})`);

      return {
        yesToken,
        noToken,
        conditionId: market.conditionId || market.condition_id,
        question: market.question || slug,
        endDate: market.endDate || market.end_date_iso,
        eventStartTime: market.eventStartTime || market.event_start_time
      };
    } catch (error) {
      return null;
    }
  }

  async fetchActiveMarket(asset: string, interval: string): Promise<MarketTokens & { slug: string } | null> {
    const slug = this.generateSlug(asset, interval);
    console.log(`🔍 Checking slug: ${slug}`);
    const tokens = await this.fetchTokensFromSlug(slug);

    if (tokens) {
      console.log(`✅ Found active market: ${slug}`);
      return { ...tokens, slug };
    } else {
      console.log(`❌ No market found for slug: ${slug}`);
    }

    return null;
  }

  private calculateNextCycleTime(interval: string): number {
    const currentTime = Date.now();
    const date = new Date(currentTime);

    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });

    const parts = formatter.formatToParts(date);
    const et: Record<string, string> = {};

    for (const p of parts) {
      if (p.type !== 'literal') {
        et[p.type] = p.value;
      }
    }

    const offset = this.getETOffsetString(date);
    let nextCycleETString: string;

    if (interval === '5m' || interval === '15m') {
      const intervalMinutes = parseInt(interval);
      const currentMinute = parseInt(et.minute);
      const nextMinute = Math.ceil(currentMinute / intervalMinutes) * intervalMinutes;

      if (nextMinute >= 60) {
        const nextHour = parseInt(et.hour) + 1;
        nextCycleETString = `${et.year}-${et.month}-${et.day}T${String(nextHour).padStart(2, '0')}:00:00${offset}`;
      } else {
        nextCycleETString = `${et.year}-${et.month}-${et.day}T${et.hour}:${String(nextMinute).padStart(2, '0')}:00${offset}`;
      }
    } else if (interval === '4h') {
      const currentHour = parseInt(et.hour);
      const nextHour = Math.ceil(currentHour / 4) * 4;

      if (nextHour >= 24) {
        const nextDay = new Date(currentTime + 24 * 60 * 60 * 1000);
        const nextDayParts = formatter.formatToParts(nextDay);
        const nextDayET: Record<string, string> = {};
        for (const p of nextDayParts) {
          if (p.type !== 'literal') {
            nextDayET[p.type] = p.value;
          }
        }
        nextCycleETString = `${nextDayET.year}-${nextDayET.month}-${nextDayET.day}T00:00:00${offset}`;
      } else {
        nextCycleETString = `${et.year}-${et.month}-${et.day}T${String(nextHour).padStart(2, '0')}:00:00${offset}`;
      }
    } else if (interval === '1h') {
      const nextHour = parseInt(et.hour) + 1;

      if (nextHour >= 24) {
        const nextDay = new Date(currentTime + 24 * 60 * 60 * 1000);
        const nextDayParts = formatter.formatToParts(nextDay);
        const nextDayET: Record<string, string> = {};
        for (const p of nextDayParts) {
          if (p.type !== 'literal') {
            nextDayET[p.type] = p.value;
          }
        }
        nextCycleETString = `${nextDayET.year}-${nextDayET.month}-${nextDayET.day}T00:00:00${offset}`;
      } else {
        nextCycleETString = `${et.year}-${et.month}-${et.day}T${String(nextHour).padStart(2, '0')}:00:00${offset}`;
      }
    } else {
      return 0;
    }

    const nextCycleDate = new Date(nextCycleETString);
    const msUntilNext = nextCycleDate.getTime() - currentTime;
    return Math.max(0, msUntilNext);
  }

  private schedulePrecisionRollover(
    asset: string,
    interval: string,
    onPriceUpdate: (data: WebSocketPriceUpdate) => void,
    onError?: (error: any) => void,
    onReconnecting?: () => void
  ) {
    if (this.rolloverTimer) {
      clearTimeout(this.rolloverTimer);
    }

    const msUntilNextCycle = this.calculateNextCycleTime(interval);

    if (msUntilNextCycle > 0 && msUntilNextCycle < 24 * 60 * 60 * 1000) {
      console.log(`⏱️  Next rollover for ${asset} ${interval} in ${Math.floor(msUntilNextCycle / 1000)}s`);

      this.rolloverTimer = setTimeout(async () => {
        console.log(`🔄 PRECISION ROLLOVER: ${asset} ${interval}`);
        if (onReconnecting) onReconnecting();

        this.disconnect();
        await new Promise(resolve => setTimeout(resolve, 500));
        await this.streamMarket(asset, interval, onPriceUpdate, onError, onReconnecting);
      }, msUntilNextCycle);
    }
  }

  async streamMarket(
    asset: string,
    interval: string,
    onPriceUpdate: (data: WebSocketPriceUpdate) => void,
    onError?: (error: any) => void,
    onReconnecting?: () => void
  ): Promise<MarketTokens | null> {
    if (this.isReconnecting) {
      console.log(`⏳ Already reconnecting ${asset} ${interval}...`);
      return null;
    }

    const marketData = await this.fetchActiveMarket(asset, interval);
    if (!marketData) {
      console.log(`⏳ No active market found for ${asset} ${interval}`);

      if (this.reconnectAttempts < this.maxReconnectAttempts) {
        this.reconnectAttempts++;
        const baseDelay = this.reconnectAttempts > 3 ? 60000 : 2000;
        const backoffDelay = Math.min(baseDelay * Math.pow(2, Math.min(this.reconnectAttempts - 1, 4)), 300000);
        console.log(`🔵 Retrying in ${Math.floor(backoffDelay/1000)}s... (attempt ${this.reconnectAttempts})`);

        setTimeout(() => {
          this.streamMarket(asset, interval, onPriceUpdate, onError, onReconnecting);
        }, backoffDelay);
      } else {
        console.log(`⏸️  Max retries reached for ${asset} ${interval}. Market may not be active yet.`);
      }

      return null;
    }

    const { slug, ...marketTokens } = marketData;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      console.log("🔌 Closing previous WebSocket connection...");
      this.ws.close();
    }

    this.ws = new WebSocket(this.clobWsUrl);

    this.ws.onopen = () => {
      console.log(`✅ WebSocket connected - Streaming ${asset.toUpperCase()} ${interval}...`);
      const tokens = [marketTokens.yesToken, marketTokens.noToken];

      // Subscribe to market updates for both YES and NO tokens
      // Per Polymarket CLOB WSS docs: https://docs.polymarket.com/developers/CLOB/websocket/wss-overview
      const subscription = {
        assets_ids: tokens,
        type: "market",
        custom_feature_enabled: true
      };
      console.log(`📤 Subscribing to market for tokens:`, tokens);
      console.log(`📤 Subscription message:`, JSON.stringify(subscription));
      this.ws!.send(JSON.stringify(subscription));

      this.activeTokens = tokens;
      this.reconnectAttempts = 0;
      this.isReconnecting = false;

      this.schedulePrecisionRollover(asset, interval, onPriceUpdate, onError, onReconnecting);
      this.startRestApiPolling(slug, asset, interval, tokens[0], onPriceUpdate);
    };

    this.ws.onmessage = (event) => {
      console.log(`📨 RAW WS message received for ${asset} ${interval}`);

      // First try to log the raw message in case it's not JSON
      if (typeof event.data === 'string' && !event.data.startsWith('{') && !event.data.startsWith('[')) {
        console.log(`📨 Non-JSON message for ${asset} ${interval}:`, event.data);
        return;
      }

      try {
        const data = JSON.parse(event.data);

        // Handle array responses (could be empty subscription confirmations)
        if (Array.isArray(data)) {
          if (data.length === 0) {
            console.log(`📨 Empty array received (likely subscription confirmation)`);
          } else {
            console.log(`📨 Array message for ${asset} ${interval} (${data.length} items):`, data);
          }
          return;
        }

        console.log(`📨 WS message for ${asset} ${interval}:`, JSON.stringify(data).substring(0, 200));
        console.log(`📨 Message keys:`, Object.keys(data));
        console.log(`📨 Message type: ${data?.type}, Event type: ${data?.event_type}`);

        // Check for different possible data structures
        if (data && data.bids && data.asks && data.bids.length > 0 && data.asks.length > 0) {
          const bestBid = parseFloat(data.bids[0]?.price || '0');
          const bestAsk = parseFloat(data.asks[0]?.price || '0');
          let midPrice = (bestBid + bestAsk) / 2;

          const spread = Math.abs(bestAsk - bestBid);
          const spreadPercent = (spread / midPrice) * 100;

          console.log(`💰 WS Orderbook for ${asset} ${interval}:`, {
            bestBid,
            bestAsk,
            midPrice,
            spread,
            spreadPercent: spreadPercent.toFixed(1) + '%',
            bidObject: data.bids[0],
            askObject: data.asks[0]
          });

          // If spread is unrealistic (>150%), try to use last traded price
          if (spreadPercent > 150) {
            console.log(`⚠️ WS: Unrealistic spread (${spreadPercent.toFixed(1)}%) for ${asset} ${interval}`);
            if (data.market && typeof data.market === 'string') {
              try {
                const marketData = JSON.parse(data.market);
                if (marketData.lastTradePrice && parseFloat(marketData.lastTradePrice) > 0) {
                  midPrice = parseFloat(marketData.lastTradePrice);
                  console.log(`✅ WS: Using last trade price: ${midPrice.toFixed(4)}`);
                }
              } catch (e) {
                // Ignore parse errors
              }
            }
          }

          const priceUpdate: WebSocketPriceUpdate = {
            asset,
            interval,
            slug,
            midPrice: midPrice.toFixed(4),
            bestBid: bestBid.toFixed(4),
            bestAsk: bestAsk.toFixed(4),
            raw: data
          };

          console.log(`💰 Price update for ${asset} ${interval}: Mid=${midPrice.toFixed(4)}, Bid=${bestBid.toFixed(4)}, Ask=${bestAsk.toFixed(4)}`);
          this.lastPriceUpdate = priceUpdate;
          onPriceUpdate(priceUpdate);
        } else {
          console.log(`⚠️ Message structure for ${asset} ${interval}:`, {
            type: data?.type,
            eventType: data?.event_type,
            hasBids: !!data?.bids,
            hasAsks: !!data?.asks,
            bidsLen: data?.bids?.length,
            asksLen: data?.asks?.length,
            allKeys: Object.keys(data),
            fullData: JSON.stringify(data).substring(0, 500)
          });
        }
      } catch (error) {
        console.error('❌ Error parsing WebSocket message:', error);
      }
    };

    this.ws.onerror = (err) => {
      console.error("❌ WebSocket Error:", err);
      if (onError) onError(err);
      this.isReconnecting = true;
      if (onReconnecting) onReconnecting();
    };

    this.ws.onclose = (event) => {
      console.log(`🔌 WebSocket closed for ${asset} ${interval} (code: ${event.code})`);

      // For abnormal closure (1006) or after few retries, fall back to REST API immediately
      if (event.code === 1006 || this.reconnectAttempts >= 2) {
        console.log(`📊 Falling back to REST API polling for ${asset} ${interval}`);
        this.isReconnecting = false;
        this.startRestApiPolling(slug, asset, interval, marketTokens.yesToken, onPriceUpdate);
        return;
      }

      if (!this.isReconnecting && this.reconnectAttempts < this.maxReconnectAttempts) {
        this.isReconnecting = true;
        this.reconnectAttempts++;

        const backoffDelay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 30000);
        console.log(`🔄 Auto-reconnecting in ${backoffDelay}ms... (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);

        if (onReconnecting) onReconnecting();

        setTimeout(() => {
          this.streamMarket(asset, interval, onPriceUpdate, onError, onReconnecting);
        }, backoffDelay);
      } else if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        console.error(`❌ Max reconnection attempts reached for ${asset} ${interval}, falling back to REST API`);
        this.isReconnecting = false;
        this.startRestApiPolling(slug, asset, interval, marketTokens.yesToken, onPriceUpdate);
      }
    };

    return marketTokens;
  }

  private async startRestApiPolling(
    slug: string,
    asset: string,
    interval: string,
    yesTokenId: string,
    onPriceUpdate: (update: WebSocketPriceUpdate) => void
  ) {
    const pollPrice = async () => {
      try {
        console.log(`📊 Polling REST API for ${asset} with token:`, yesTokenId);

        // Fetch market summary to get current outcome prices
        const marketProxyUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/polymarket-proxy?endpoint=market-by-slug&slug=${encodeURIComponent(slug)}`;
        const orderbookProxyUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/polymarket-proxy?endpoint=orderbook&token_id=${yesTokenId}`;

        // Fetch both in parallel
        const [marketResponse, orderbookResponse] = await Promise.all([
          fetch(marketProxyUrl, {
            headers: { 'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}` }
          }),
          fetch(orderbookProxyUrl, {
            headers: { 'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}` }
          })
        ]);

        let marketData = null;
        if (marketResponse.ok) {
          marketData = await marketResponse.json();
          console.log(`📊 Market summary for ${slug}:`, JSON.stringify(marketData).substring(0, 300));
          console.log(`📊 Market data keys:`, Object.keys(marketData || {}));
          console.log(`📊 Has outcomePrices:`, !!marketData?.outcomePrices);
          console.log(`📊 outcomePrices value:`, marketData?.outcomePrices);
        } else {
          console.log(`⚠️ Market summary fetch failed: ${marketResponse.status}`);
        }

        if (!orderbookResponse.ok) {
          console.log(`⚠️ REST API poll failed: ${orderbookResponse.status} for token ${yesTokenId}`);
          return;
        }

        const data = await orderbookResponse.json();
        console.log(`📊 REST API response for ${asset}:`, JSON.stringify(data).substring(0, 500));

        if (data && data.bids && data.asks && data.bids.length > 0 && data.asks.length > 0) {
          const bestBid = parseFloat(data.bids[0].price);
          const bestAsk = parseFloat(data.asks[0].price);
          let midPrice = (bestBid + bestAsk) / 2;

          // Check for unrealistic spreads (>80% spread suggests no real liquidity)
          const spread = Math.abs(bestAsk - bestBid);
          const spreadPercent = (spread / midPrice) * 100;

          console.log(`📊 Orderbook analysis for ${asset} ${interval}:`, {
            bestBid,
            bestAsk,
            spread,
            spreadPercent: spreadPercent.toFixed(1) + '%',
            bidSize: data.bids[0].size,
            askSize: data.asks[0].size,
            market: data.market,
            last: data.last
          });

          // If spread is unrealistic, try to use market outcome prices
          if (spreadPercent > 150 && marketData) {
            console.log(`⚠️ Unrealistic spread (${spreadPercent.toFixed(1)}%) for ${asset} ${interval}, using market outcome prices`);
            console.log(`📊 Market data structure:`, {
              hasOutcomePrices: !!marketData.outcomePrices,
              outcomePricesType: typeof marketData.outcomePrices,
              outcomePricesValue: marketData.outcomePrices
            });

            // The API returns a single market object with outcomePrices as a JSON string
            if (marketData.outcomePrices) {
              try {
                // outcomePrices is a JSON string like "[\"0.45\", \"0.55\"]"
                const pricesArray = JSON.parse(marketData.outcomePrices);
                console.log(`📊 Parsed outcome prices:`, pricesArray);

                if (Array.isArray(pricesArray) && pricesArray.length >= 1) {
                  const yesPrice = parseFloat(pricesArray[0]);
                  if (yesPrice > 0 && yesPrice < 1) {
                    midPrice = yesPrice; // YES token price (UP)
                    console.log(`✅ Using market outcome price (YES/UP): ${midPrice.toFixed(4)}`);
                  } else {
                    console.log(`⚠️ Invalid YES price value: ${yesPrice}`);
                  }
                } else {
                  console.log(`⚠️ Prices array invalid:`, { isArray: Array.isArray(pricesArray), length: pricesArray?.length });
                }
              } catch (e) {
                console.error(`❌ Failed to parse outcomePrices:`, e, marketData.outcomePrices);
              }
            } else {
              console.log(`⚠️ No outcomePrices in market data`);
            }
          }

          const priceUpdate: WebSocketPriceUpdate = {
            asset,
            interval,
            slug,
            midPrice: midPrice.toFixed(4),
            bestBid: bestBid.toFixed(4),
            bestAsk: bestAsk.toFixed(4),
            raw: data
          };

          console.log(`💰 REST API price for ${asset} ${interval}: Mid=${midPrice.toFixed(4)}, Bid=${bestBid.toFixed(4)}, Ask=${bestAsk.toFixed(4)}`);
          this.lastPriceUpdate = priceUpdate;
          onPriceUpdate(priceUpdate);
        } else {
          console.log(`⚠️ Invalid REST API data structure:`, { hasBids: !!data?.bids, hasAsks: !!data?.asks, fullResponse: JSON.stringify(data).substring(0, 300) });
        }
      } catch (error) {
        console.log(`⚠️ REST API poll error:`, error);
      }
    };

    pollPrice();

    this.pollingTimer = setInterval(pollPrice, this.pollingInterval);
    console.log(`📊 Started REST API polling every ${this.pollingInterval}ms for ${asset} ${interval}`);
  }

  disconnect() {
    if (this.rolloverTimer) {
      clearTimeout(this.rolloverTimer);
      this.rolloverTimer = null;
    }

    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
      console.log('📊 Stopped REST API polling');
    }

    if (this.ws) {
      console.log('🔌 Disconnecting WebSocket...');
      this.ws.close();
      this.ws = null;
      this.activeTokens = [];
    }

    this.isReconnecting = false;
    this.reconnectAttempts = 0;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }
}

export const polymarketWebSocket = new PolymarketWebSocketStreamer();
