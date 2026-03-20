# Server-Side Trading Runtime

## Overview

The bot now runs as a server-driven system:

- `trading-bot` starts and stops user bot sessions.
- `live-market-worker` refreshes `live_market_data` for active sessions.
- `trading-worker` evaluates signals, places paper/live orders, charges fees, and processes claims.
- Supabase Realtime streams `live_market_data`, `positions`, and `bot_logs` back to the UI.

The browser is a dashboard only. Closing the tab must not stop the bot.

## Runtime Flow

### Start

When a user clicks `Start Trading`:

1. `trading-bot` validates the saved config and live-trading readiness.
2. A new `bot_sessions` row is created.
3. `trading-bot` immediately refreshes live markets for that user.
4. `trading-bot` immediately runs one user-scoped trading cycle.
5. The UI subscribes to database updates for the returned `bot_session_id`.

### Ongoing Server Execution

The ongoing loop is server-driven:

- `pg_cron` triggers `trading-worker` on a fixed interval.
- `pg_cron` triggers `live-market-worker` every second for active sessions.
- Before each trading cycle, `trading-worker` also refreshes live market rows through `live-market-worker`.
- `trading-worker` then processes all active sessions, updates positions/trades/logs, and runs auto-claim checks.

This means the trading cycle and live market rows do not depend on any browser timer.

### Stop

When a user clicks `Stop Trading`:

1. Active `bot_sessions` are marked inactive.
2. `trading_configs.is_active` is set to `false`.
3. The UI unsubscribes from the old session.

## Proxy Routing

Live Polymarket access is proxy-aware:

- `execution.clob_proxy_url` is used for authenticated CLOB requests, order execution, and balance/auth validation.
- `execution.gamma_proxy_url` and `execution.data_proxy_url` override public Polymarket reads when needed.
- If only a general proxy base is provided, the bot derives `/gamma-api` and `/data-api` paths from it.
- Proxy header validation runs before live trading and before live order placement.

## Trading Access Refresh

After a user imports the generated wallet into Polymarket and clicks `Enable Trading`, the app should call:

- `FETCH TRADING ACCESS` in the Wallet tab, or
- the automatic pre-start credential refresh in `TradingPanel`.

That server path resolves the current proxy/funder wallet and derives fresh API credentials for the configured wallet.

## Claims

Claim execution is server-side:

- Manual claim requests go through `trading-worker` with `action: "claim"`.
- Auto-claim uses `auto_claim_settings`.
- Claim fees use the same fee wallet and fee percentage as buy/sell fees.

## Debugging

Key freshness markers:

- `bot_sessions.last_poll_at`
- `live_market_data.polled_at`
- `bot_logs.created_at`

If live rows stop updating while `trading-worker` logs continue, inspect the `live-market-worker` path first.
