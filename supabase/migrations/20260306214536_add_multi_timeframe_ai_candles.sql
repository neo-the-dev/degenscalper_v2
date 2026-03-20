/*
  # Add Multi-Timeframe Support for AI Historical Candles

  1. Changes to ai_historical_candles
    - Add `timeframe` column to support 5m, 15m, 1h, 4h, 1d candles
    - Update unique constraint to include timeframe
    - Default existing candles to '5m' timeframe

  2. Changes to ai_analysis_cache
    - Add `timeframe` column to support per-timeframe analysis
    - Update unique constraint

  3. Security
    - No RLS changes needed as tables already have RLS enabled
*/

ALTER TABLE ai_historical_candles
ADD COLUMN IF NOT EXISTS timeframe text NOT NULL DEFAULT '5m';


DROP INDEX IF EXISTS ai_historical_candles_asset_timestamp_key;


CREATE UNIQUE INDEX IF NOT EXISTS ai_historical_candles_asset_timeframe_timestamp_key
ON ai_historical_candles (asset, timeframe, timestamp);


CREATE INDEX IF NOT EXISTS ai_historical_candles_timeframe_idx
ON ai_historical_candles (timeframe);


CREATE INDEX IF NOT EXISTS ai_historical_candles_asset_timeframe_idx
ON ai_historical_candles (asset, timeframe);


ALTER TABLE ai_analysis_cache
ADD COLUMN IF NOT EXISTS timeframe text NOT NULL DEFAULT '5m';


DROP INDEX IF EXISTS ai_analysis_cache_asset_analysis_type_idx;


CREATE UNIQUE INDEX IF NOT EXISTS ai_analysis_cache_asset_timeframe_analysis_type_key
ON ai_analysis_cache (asset, timeframe, analysis_type);


ALTER TABLE ai_analysis_status
ADD COLUMN IF NOT EXISTS timeframe text NOT NULL DEFAULT '5m';


CREATE INDEX IF NOT EXISTS ai_analysis_status_asset_timeframe_idx
ON ai_analysis_status (asset, timeframe);

;
