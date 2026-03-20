/*
  # Harden wallet storage and retire legacy private-key formats

  1. Schema Changes
    - Add `vault_version` to `user_wallets`
    - Add `updated_at` to `user_wallets`

  2. Security Reset
    - Delete all previously stored wallet rows because legacy rows were stored with weak reversible encoding
    - Remove any cached live-trading private key or API credentials
    - Clear stored funder addresses so users must re-enable the regenerated wallet on Polymarket
    - Stop all active bots
    - Remove legacy `credentials.poly_private_key` values from saved config JSON

  3. Notes
    - User accounts, history, and trading data are preserved
    - All users must create a new wallet from the Wallet tab after this migration
*/

ALTER TABLE user_wallets
ADD COLUMN IF NOT EXISTS vault_version integer NOT NULL DEFAULT 2;

ALTER TABLE user_wallets
ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DELETE FROM user_wallets;

UPDATE trading_configs
SET
  is_active = false,
  poly_private_key = null,
  poly_funder = null,
  poly_api_key = null,
  poly_api_secret = null,
  poly_api_passphrase = null,
  config_data = CASE
    WHEN config_data ? 'credentials'
      THEN jsonb_set(
        config_data,
        '{credentials}',
        COALESCE(config_data->'credentials', '{}'::jsonb) - 'poly_private_key'
      )
    ELSE config_data
  END,
  updated_at = now();

UPDATE bot_sessions
SET
  is_active = false,
  stopped_at = COALESCE(stopped_at, now())
WHERE is_active = true;
