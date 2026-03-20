const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const BINANCE_API = 'https://api.binance.com/api/v3';
const BINANCE_US_API = 'https://api.binance.us/api/v3';

// Symbol mapping for price APIs
const SYMBOL_MAP: Record<string, string> = {
  'BTC': 'bitcoin',
  'ETH': 'ethereum',
  'SOL': 'solana',
  'XRP': 'ripple'
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const url = new URL(req.url);
    const endpoint = url.searchParams.get('endpoint');

    if (!endpoint) {
      return new Response(
        JSON.stringify({ error: 'Missing endpoint parameter' }),
        {
          status: 400,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
          },
        }
      );
    }

    // Check if this is a ticker/price request
    const tickerMatch = endpoint.match(/\/ticker\/price\?symbol=(\w+)/);

    if (tickerMatch) {
      const symbol = tickerMatch[1]; // e.g., BTCUSDT
      const asset = symbol.replace('USDT', ''); // e.g., BTC
      const coinId = SYMBOL_MAP[asset];

      if (coinId) {
        // Use CoinGecko as fallback for price data
        const coinGeckoUrl = `https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd`;
        console.log(`[Binance Proxy] Using CoinGecko: ${coinGeckoUrl}`);

        const response = await fetch(coinGeckoUrl);
        if (response.ok) {
          const data = await response.json();
          const price = data[coinId]?.usd;

          if (price) {
            // Return in Binance format
            return new Response(
              JSON.stringify({ symbol, price: price.toString() }),
              {
                status: 200,
                headers: {
                  ...corsHeaders,
                  'Content-Type': 'application/json',
                },
              }
            );
          }
        }
      }
    }

    // Try Binance US first (less restrictive)
    let binanceUrl = `${BINANCE_US_API}${endpoint}`;
    console.log(`[Binance Proxy] Trying Binance US: ${binanceUrl}`);

    let binanceResponse = await fetch(binanceUrl);

    // If Binance US fails, try regular Binance
    if (!binanceResponse.ok) {
      console.log(`[Binance Proxy] Binance US failed, trying main API`);
      binanceUrl = `${BINANCE_API}${endpoint}`;
      binanceResponse = await fetch(binanceUrl);
    }

    if (!binanceResponse.ok) {
      console.error(`[Binance Proxy] Error: ${binanceResponse.statusText}`);
      return new Response(
        JSON.stringify({ error: `Binance API error: ${binanceResponse.statusText}` }),
        {
          status: binanceResponse.status,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
          },
        }
      );
    }

    const data = await binanceResponse.json();

    return new Response(
      JSON.stringify(data),
      {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
        },
      }
    );
  } catch (error) {
    console.error('[Binance Proxy] Error:', error);
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
        },
      }
    );
  }
});
