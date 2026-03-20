/*
  # Add unique constraint for live market data upserts

  1. Changes
    - Add unique constraint on `(bot_session_id, market_id)` to `live_market_data` table
    - This enables efficient upserts instead of delete+insert cycles
    - Reduces realtime event noise and improves update frequency

  2. Important Notes
    - Cleans up any duplicate rows first to allow constraint creation
    - Uses IF NOT EXISTS pattern for safety
*/

DO $$
BEGIN
  DELETE FROM live_market_data a
  USING live_market_data b
  WHERE a.id > b.id
    AND a.bot_session_id = b.bot_session_id
    AND a.market_id = b.market_id;


  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'live_market_data_session_market_unique'
  ) THEN
    ALTER TABLE live_market_data
      ADD CONSTRAINT live_market_data_session_market_unique
      UNIQUE (bot_session_id, market_id);

  END IF;

END $$;

;
