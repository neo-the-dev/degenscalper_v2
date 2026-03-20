/*
  # Add Volume and Quartile Columns to Live Market Data

  ## Changes
  1. Add `volume` column to track market trading volume
  2. Add `quartile` column to categorize markets by volume (1-4)
  3. Both columns have default values

  ## Notes
  - Quartile 1 = low volume, Quartile 4 = high volume
  - Volume thresholds vary by market type (5M, 15M, 1H, 4H)
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'live_market_data' AND column_name = 'volume'
  ) THEN
    ALTER TABLE live_market_data ADD COLUMN volume numeric DEFAULT 0;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'live_market_data' AND column_name = 'quartile'
  ) THEN
    ALTER TABLE live_market_data ADD COLUMN quartile integer DEFAULT 1;

  END IF;

END $$;

;
