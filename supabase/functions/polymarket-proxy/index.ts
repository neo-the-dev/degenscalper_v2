import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { resolvePolymarketApiBases } from "../_shared/managedPolymarketProxy.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, Cache-Control, Pragma",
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
    const { clobApi, gammaApi, dataApi } = resolvePolymarketApiBases({}, {
      clobApi: 'https://clob.polymarket.com',
      gammaApi: 'https://gamma-api.polymarket.com',
      dataApi: 'https://data-api.polymarket.com',
    });

    let apiUrl = '';

    if (endpoint === 'balance') {
      const address = url.searchParams.get('address');
      if (!address) {
        return new Response(
          JSON.stringify({ error: 'Missing required parameter: address' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      apiUrl = `${dataApi}/value?user=${address}`;

    } else if (endpoint === 'positions') {
      const address = url.searchParams.get('address');
      if (!address) {
        return new Response(
          JSON.stringify({ error: 'Missing required parameter: address' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      apiUrl = `${dataApi}/positions?user=${address}`;

    } else if (endpoint === 'markets') {
      const search = url.searchParams.get('search');
      const active = url.searchParams.get('active') || 'true';
      const closed = url.searchParams.get('closed') || 'false';
      const limit = url.searchParams.get('limit') || '100';
      const tag = url.searchParams.get('tag');
      const eventSlug = url.searchParams.get('event_slug');

      apiUrl = `${gammaApi}/markets?active=${active}&closed=${closed}&limit=${limit}`;
      if (search) {
        apiUrl += `&_s=${encodeURIComponent(search)}`;
      }
      if (tag) {
        apiUrl += `&tag=${encodeURIComponent(tag)}`;
      }
      if (eventSlug) {
        apiUrl += `&event_slug=${encodeURIComponent(eventSlug)}`;
      }

    } else if (endpoint === 'orderbook') {
      const tokenId = url.searchParams.get('token_id');
      if (!tokenId) {
        return new Response(
          JSON.stringify({ error: 'Missing required parameter: token_id' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      // Use /book endpoint with token_id query parameter
      apiUrl = `${clobApi}/book?token_id=${tokenId}`;

    } else if (endpoint === 'market-by-slug') {
      const slug = url.searchParams.get('slug');
      if (!slug) {
        return new Response(
          JSON.stringify({ error: 'Missing required parameter: slug' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      apiUrl = `${gammaApi}/markets/slug/${encodeURIComponent(slug)}`;

    } else if (endpoint === 'events') {
      const slug = url.searchParams.get('slug');
      if (!slug) {
        return new Response(
          JSON.stringify({ error: 'Missing required parameter: slug' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      apiUrl = `${gammaApi}/events?slug=${encodeURIComponent(slug)}`;

    } else {
      return new Response(
        JSON.stringify({ error: 'Invalid endpoint. Use: balance, positions, markets, market-by-slug, events, or orderbook' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Fetching from Polymarket API:', apiUrl);

    const response = await fetch(apiUrl, {
      headers: {
        'Accept': 'application/json',
      },
    });

    console.log('API response status:', response.status);

    if (!response.ok) {
      const errorText = await response.text();
      console.error('API error:', errorText);
      throw new Error(`Polymarket API returned ${response.status}: ${errorText}`);
    }

    const data = await response.json();

    return new Response(
      JSON.stringify(data),
      {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0'
        },
      }
    );
  } catch (error) {
    console.error('Proxy error:', error);

    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Unknown error',
      }),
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
