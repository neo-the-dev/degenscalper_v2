# Live Fee Setup

Live buy and sell fees are now charged at `0.1%` and sent to:

`0xa7876910cF4bB7011bEdf9B21D47184689271313`

## Important

Polymarket live funds are typically held in the user's proxy wallet, not the exported EOA private key. Because of that, proxy-wallet fee transfers use the Polymarket relayer and require builder credentials on the server.

Set these Supabase Edge Function environment variables:

- `POLYMARKET_BUILDER_API_KEY`
- `POLYMARKET_BUILDER_SECRET`
- `POLYMARKET_BUILDER_PASSPHRASE`

Optional:

- `POLYMARKET_RELAYER_URL`
  - Defaults to `https://relayer-v2.polymarket.com`

## Current behavior

- `BUY`: fee is recorded and transferred live in USDC
- `SELL`: fee is recorded and transferred live in USDC
- `AUTOCLAIM`: not charged yet, because resolved-market auto-claim is not implemented in the bot's live path
