/*
  # Fix AI Historical Candles Unique Constraint

  1. Changes
    - Drop the old unique constraint that only uses (asset, timestamp)
    - Keep the new constraint that uses (asset, timeframe, timestamp)
    - This allows storing candles for different timeframes

  2. Important
    - The old constraint conflicts with multi-timeframe support
*/

ALTER TABLE ai_historical_candles 
DROP CONSTRAINT IF EXISTS ai_candles_asset_timestamp_unique;

;
