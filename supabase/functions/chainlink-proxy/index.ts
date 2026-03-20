import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface ChainlinkPrice {
  price: number;
  timestamp: number;
  source: string;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    let asset: string | null = null;
    let timestamp: number | null = null;

    if (req.method === "POST") {
      const body = await req.json();
      asset = body.asset?.toUpperCase();
      timestamp = body.timestamp ? Number(body.timestamp) : null;
    } else {
      const url = new URL(req.url);
      asset = url.searchParams.get("asset")?.toUpperCase() || null;
      timestamp = url.searchParams.get("timestamp") ? Number(url.searchParams.get("timestamp")) : null;
    }

    if (!asset || !['BTC', 'ETH', 'SOL', 'XRP'].includes(asset)) {
      return new Response(
        JSON.stringify({ error: "Invalid asset. Supported: BTC, ETH, SOL, XRP" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let price: number | null = null;
    let source = 'unknown';

    if (timestamp) {
      const timestampMs = timestamp * 1000;
      const now = Date.now();

      if (now - timestampMs < 120000) {
        const binanceSymbol = `${asset}USDT`;
        const response = await fetch(
          `https://api.binance.com/api/v3/klines?symbol=${binanceSymbol}&interval=1m&startTime=${timestampMs}&limit=1`
        );
        if (response.ok) {
          const klines = await response.json();
          if (klines && klines.length > 0 && !klines.code) {
            price = parseFloat(klines[0][1]);
            source = 'binance_historical';
          }
        }
      }

      if (!price) {
        try {
          const ccResponse = await fetch(
            `https://min-api.cryptocompare.com/data/v2/histominute?fsym=${asset}&tsym=USD&limit=1&toTs=${timestamp}`
          );
          if (ccResponse.ok) {
            const ccData = await ccResponse.json();
            if (ccData.Response === 'Success' && ccData.Data?.Data?.length > 0) {
              const candles = ccData.Data.Data;
              const targetCandle = candles.find((c: any) => c.time === timestamp);
              if (targetCandle) {
                price = targetCandle.open;
                source = 'cryptocompare_historical';
              } else if (candles.length > 0) {
                price = candles[candles.length - 1].open;
                source = 'cryptocompare_historical_approx';
              }
            }
          }
        } catch (e) {
          console.error('CryptoCompare error:', e);
        }
      }

      if (!price) {
        try {
          const coinbaseIds: Record<string, string> = {
            'BTC': 'BTC-USD', 'ETH': 'ETH-USD', 'SOL': 'SOL-USD', 'XRP': 'XRP-USD'
          };
          const coinbaseId = coinbaseIds[asset];
          if (coinbaseId) {
            const startDate = new Date(timestampMs).toISOString();
            const endDate = new Date(timestampMs + 60000).toISOString();
            const response = await fetch(
              `https://api.exchange.coinbase.com/products/${coinbaseId}/candles?granularity=60&start=${startDate}&end=${endDate}`
            );
            if (response.ok) {
              const candles = await response.json();
              if (candles && candles.length > 0) {
                price = parseFloat(candles[0][3]);
                source = 'coinbase_historical';
              }
            }
          }
        } catch (e) {
          console.error('Coinbase error:', e);
        }
      }
    }

    if (!price) {
      const binanceSymbol = `${asset}USDT`;
      const response = await fetch(
        `https://api.binance.com/api/v3/ticker/price?symbol=${binanceSymbol}`
      );
      if (response.ok) {
        const data = await response.json();
        price = parseFloat(data.price);
        source = 'binance_current';
      }
    }

    if (!price) {
      return new Response(
        JSON.stringify({ error: "Could not fetch price" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const result: ChainlinkPrice = {
      price,
      timestamp: timestamp || Math.floor(Date.now() / 1000),
      source
    };

    return new Response(
      JSON.stringify(result),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error: any) {
    console.error("Chainlink proxy error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
