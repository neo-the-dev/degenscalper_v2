/*
  # Add Target Price and Opening Price to Positions

  ## Overview
  This migration adds two new columns to the positions table that are critical
  for determining win/loss at market settlement time.

  ## New Columns on `positions`
  - `target_price` (numeric) - The price target the crypto needs to beat (from Polymarket)
  - `opening_price` (numeric) - The crypto price at the time of market open (for reference)

  ## Why These Are Needed
  When a market expires (countdown hits 0), we need to:
  1. Fetch the final crypto price from Chainlink
  2. Compare it to the target_price stored at position creation
  3. Determine if the position won (price beat target) or lost

  Without storing target_price at position creation time, we cannot reliably
  determine win/loss because the live_market_data may have been cleaned up.
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'target_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN target_price numeric DEFAULT 0;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'opening_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN opening_price numeric DEFAULT 0;

  END IF;

END $$;

;
