/*
  # Add opening_price column to live_market_data

  1. Changes
    - Add `opening_price` column to `live_market_data` table to store the asset price at market start time
    - This enables accurate % difference calculations between current price and opening price

  2. Notes
    - Opening price is captured when market first starts
    - Used as "Price to Beat" reference for calculating price movements
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'live_market_data' AND column_name = 'opening_price'
  ) THEN
    ALTER TABLE live_market_data ADD COLUMN opening_price numeric DEFAULT 0;

  END IF;

END $$;
;
