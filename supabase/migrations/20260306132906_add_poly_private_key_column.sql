/*
  # Add Polymarket Private Key Column

  1. Changes
    - Add `poly_private_key` column to `trading_configs` table
      - Stores the user's raw private key for server-side trading
      - Required for the trading-worker to execute live trades on Polymarket
  
  2. Notes
    - This field is nullable to support backward compatibility
    - Users can either:
      - Generate a wallet in the app (stored in user_wallets with password)
      - Or provide a raw private key for automated trading
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'poly_private_key'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN poly_private_key TEXT;

  END IF;

END $$;

;
