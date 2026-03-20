# Managed Polymarket Gateway

This bot now supports an operator-managed shared gateway so end users do not need
to configure their own CLOB, Gamma, or Data proxy URLs.

## What changed

- Per-user proxy URL fields are deprecated and stripped from saved config.
- Supabase functions can now use one shared base URL from the environment.
- The browser still talks to Supabase functions. Supabase functions talk to your
  Finland-hosted gateway.

## Supabase secret

After your gateway is live, set one project secret:

```powershell
npx supabase secrets set POLYMARKET_SHARED_PROXY_URL=https://proxy.example.com --linked
```

Then redeploy the Polymarket-facing functions:

```powershell
npx supabase functions deploy polymarket-proxy --use-api
npx supabase functions deploy polymarket-auth --use-api
npx supabase functions deploy trading-bot --use-api
npx supabase functions deploy live-market-worker --use-api
npx supabase functions deploy trading-worker --use-api
```

## Gateway behavior

Use one base URL, for example:

```text
https://proxy.example.com
```

The bot expects the gateway to expose:

- `https://proxy.example.com/time`
- `https://proxy.example.com/auth/...`
- `https://proxy.example.com/book?...`
- `https://proxy.example.com/order...`
- `https://proxy.example.com/gamma-api/...`
- `https://proxy.example.com/data-api/...`

## Nginx

Use `docs/nginx/polymarket-shared-gateway.conf` as the starting point.

Key requirements:

- `underscores_in_headers on;`
- `ignore_invalid_headers off;`
- `/gamma-api/*` must forward to `gamma-api.polymarket.com`
- `/data-api/*` must forward to `data-api.polymarket.com`
- everything else must forward to `clob.polymarket.com`

## Operator notes

- Finland hosting helps only if the outbound requests to Polymarket originate from
  that host.
- The database region does not replace the need for an allowed-region gateway.
- When the shared gateway is configured, users no longer need to paste proxy URLs
  into their config.
