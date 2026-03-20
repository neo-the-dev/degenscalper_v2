/*
  # Add Polymarket API Credentials Storage

  1. New Columns on `trading_configs`
    - `poly_api_key` (text) - Polymarket CLOB API key
    - `poly_api_secret` (text) - Polymarket CLOB API secret (for HMAC signing)
    - `poly_api_passphrase` (text) - Polymarket CLOB API passphrase
  
  2. Notes
    - These credentials are derived from the user's wallet private key via L1 auth
    - They are cached so we don't need to re-derive on every trade
    - Stored alongside existing poly_private_key field
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'poly_api_key'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN poly_api_key text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'poly_api_secret'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN poly_api_secret text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'poly_api_passphrase'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN poly_api_passphrase text;

  END IF;

END $$;

;
