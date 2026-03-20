class PolymarketStreamer {
    constructor() {
        this.ws = null;
        this.activeTokens = [];
        this.clobWsUrl = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
        
        // Map short tickers to full names for the 1-hour markets
        this.assetMap = {
            'btc': 'bitcoin',
            'eth': 'ethereum',
            'sol': 'solana'
        };
    }

    /**
     * Master function to generate the correct slug format based on the interval.
     */
    generateSlug(asset, interval, targetDate = new Date()) {
        const nowSeconds = Math.floor(targetDate.getTime() / 1000);
        asset = asset.toLowerCase();

        if (interval === '5m' || interval === '15m') {
            const minutes = parseInt(interval);
            const intervalSeconds = minutes * 60;
            const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
            return `${asset}-updown-${interval}-${timestamp}`;
        } 
        
        else if (interval === '4h') {
            const intervalSeconds = 4 * 3600; // 14,400s
            const offsetSeconds = 3600;       // 1-hour offset
            const baseTime = nowSeconds - offsetSeconds;
            const timestamp = (Math.floor(baseTime / intervalSeconds) * intervalSeconds) + offsetSeconds;
            return `${asset}-updown-4h-${timestamp}`;
        } 
        
        else if (interval === '1h') {
            // 1h markets use the spelled-out English format in Eastern Time
            const fullName = this.assetMap[asset] || asset;
            const formatter = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', hour12: true
            });
            
            const parts = formatter.formatToParts(targetDate);
            let month = '', day = '', year = '', hour = '', ampm = '';
            
            for (const p of parts) {
                if (p.type === 'month') month = p.value.toLowerCase();
                if (p.type === 'day') day = p.value;
                if (p.type === 'year') year = p.value;
                if (p.type === 'hour') hour = p.value;
                if (p.type === 'dayPeriod') ampm = p.value.toLowerCase();
            }
            return `${fullName}-up-or-down-${month}-${day}-${year}-${hour}${ampm}-et`;
        }
        
        throw new Error("Unsupported interval. Use '5m', '15m', '1h', or '4h'.");
    }

    /**
     * Fetches the unique Token IDs required for the WebSocket.
     */
    async fetchTokensFromSlug(slug) {
        const timestamp = Date.now(); // Cache-busting
        const url = `https://gamma-api.polymarket.com/events?slug=${slug}&_t=${timestamp}`;

        try {
            const response = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
            const data = await response.json();

            if (!data || data.length === 0) {
                console.warn(`⚠️ Market not found for slug: ${slug} (might not be generated yet)`);
                return null;
            }

            const market = data[0].markets[0]; 
            const yesToken = market.tokens.find(t => t.outcome === 'Yes').token_id;
            const noToken = market.tokens.find(t => t.outcome === 'No').token_id;

            return [yesToken, noToken];
        } catch (error) {
            console.error(`❌ API Error fetching slug ${slug}:`, error);
            return null;
        }
    }

    /**
     * Main entry point: Generates slug, gets tokens, and starts streaming data.
     */
    async streamMarket(asset, interval, onPriceUpdate) {
        const slug = this.generateSlug(asset, interval);
        console.log(`🔍 [${interval}] Generated target slug: ${slug}`);

        const tokens = await this.fetchTokensFromSlug(slug);
        if (!tokens) return; // Exit if market isn't live yet

        // Close old connection if rolling over to a new market cycle
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            console.log("🔌 Closing previous connection...");
            this.ws.close();
        }

        this.ws = new WebSocket(this.clobWsUrl);

        this.ws.onopen = () => {
            console.log(`✅ Connected to WebSocket. Streaming ${asset.toUpperCase()} ${interval}...`);
            this.ws.send(JSON.stringify({ assets: tokens, type: "market" }));
            this.activeTokens = tokens;
        };

        this.ws.onmessage = (event) => {
            const data = JSON.parse(event.data);
            
            // Filter for valid orderbook updates
            if (data && data.bids && data.asks) {
                const bestBid = data.bids[0]?.price || 0;
                const bestAsk = data.asks[0]?.price || 0;
                const midPrice = (parseFloat(bestBid) + parseFloat(bestAsk)) / 2;
                
                // Fire the callback with clean data
                onPriceUpdate({
                    asset,
                    interval,
                    slug,
                    midPrice: midPrice.toFixed(4),
                    bestBid,
                    bestAsk,
                    raw: data
                });
            }
        };

        this.ws.onerror = (err) => console.error("❌ WS Error:", err);
    }
}
