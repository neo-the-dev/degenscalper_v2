/*
  # Add Polymarket Funder Address Field

  1. Changes
    - Add `poly_funder` column to `trading_configs` table
      - Stores the user's Polymarket proxy wallet address
      - This is different from their EOA address derived from private key
      - Required for fetching accurate balance from Polymarket
  
  2. Notes
    - This field is nullable to support backward compatibility
    - Users must manually enter their Polymarket proxy wallet address
    - The address can be found at polymarket.com/settings
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'poly_funder'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN poly_funder TEXT;

  END IF;

END $$;

;
