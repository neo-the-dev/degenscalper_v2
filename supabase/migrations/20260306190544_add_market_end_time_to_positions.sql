/*
  # Add Market End Time to Positions

  1. Changes
    - Add `market_end_time` column to positions table to track when the market closes
    - Add `final_crypto_price` column to store the crypto price at market close
    - Add `settlement_pending` column to mark positions awaiting settlement

  2. Purpose
    - Prevents new market data from affecting positions from ended markets
    - Allows proper settlement based on the actual market close price
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'market_end_time'
  ) THEN
    ALTER TABLE positions ADD COLUMN market_end_time timestamptz;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'final_crypto_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN final_crypto_price numeric;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'settlement_pending'
  ) THEN
    ALTER TABLE positions ADD COLUMN settlement_pending boolean DEFAULT false;

  END IF;

END $$;


COMMENT ON COLUMN positions.market_end_time IS 'The timestamp when the market for this position ends/closes';

COMMENT ON COLUMN positions.final_crypto_price IS 'The crypto price captured at market close for settlement';

COMMENT ON COLUMN positions.settlement_pending IS 'Whether this position is awaiting settlement after market close';
;
