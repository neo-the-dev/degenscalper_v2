/*
  # Add AI Historical Candles & Analysis Tables (Shared Across Users)

  1. New Tables
    - `ai_historical_candles` - Stores 180 days of real 5-minute candle data from Binance
      - `id` (uuid, primary key)
      - `asset` (text) - BTC, ETH, SOL, XRP
      - `timestamp` (timestamptz) - candle timestamp
      - `open`, `high`, `low`, `close`, `volume` (numeric) - OHLCV data
      - `rsi`, `macd_line`, `macd_signal`, `macd_histogram` - RSI & MACD indicators
      - `bb_upper`, `bb_middle`, `bb_lower` - Bollinger Bands
      - `ema_20`, `sma_50`, `sma_200` - Moving averages
      - `stochastic_k`, `stochastic_d` - Stochastic oscillator
      - `atr` - Average True Range
      - `obv` - On-Balance Volume
      - `adx` - Average Directional Index
      - `cci` - Commodity Channel Index
      - `vwap` - Volume Weighted Average Price
      - `williams_r` - Williams %R
      - Composite unique on (asset, timestamp)
      
    - `ai_analysis_cache` - Stores OpenAI analysis results per asset
      - `id` (uuid, primary key)
      - `asset` (text) - BTC, ETH, SOL, XRP
      - `analysis_type` (text) - 'full_180d', 'incremental'
      - `analysis_result` (jsonb) - AI analysis output with reversal patterns
      - `candles_analyzed` (integer) - count of candles analyzed
      - `last_candle_timestamp` (timestamptz) - latest candle in this analysis
      - `model_used` (text) - OpenAI model name
      - `created_at` (timestamptz)
      - Shared data: all users benefit from the same analysis

    - `ai_analysis_status` - Tracks analysis progress
      - `id` (uuid, primary key)
      - `asset` (text) 
      - `status` (text) - pending, fetching_candles, computing_indicators, analyzing_ai, completed, failed
      - `progress_pct` (integer) - 0-100
      - `message` (text) - current status message
      - `triggered_by` (uuid) - user who triggered it
      - `started_at`, `completed_at` (timestamptz)

  2. Security
    - RLS enabled on all tables
    - ai_historical_candles: readable by all authenticated users (shared data)
    - ai_analysis_cache: readable by all authenticated users
    - ai_analysis_status: readable by all, insertable/updatable by authenticated users

  3. Indexes
    - Fast lookups by asset + timestamp for candle data
    - Fast lookups by asset for analysis cache
*/

CREATE TABLE IF NOT EXISTS ai_historical_candles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset text NOT NULL,
  timestamp timestamptz NOT NULL,
  open numeric NOT NULL,
  high numeric NOT NULL,
  low numeric NOT NULL,
  close numeric NOT NULL,
  volume numeric NOT NULL DEFAULT 0,
  rsi numeric,
  macd_line numeric,
  macd_signal numeric,
  macd_histogram numeric,
  bb_upper numeric,
  bb_middle numeric,
  bb_lower numeric,
  ema_20 numeric,
  sma_50 numeric,
  sma_200 numeric,
  stochastic_k numeric,
  stochastic_d numeric,
  atr numeric,
  obv numeric,
  adx numeric,
  cci numeric,
  vwap numeric,
  williams_r numeric,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT ai_candles_asset_timestamp_unique UNIQUE (asset, timestamp)
);


CREATE INDEX IF NOT EXISTS idx_ai_candles_asset ON ai_historical_candles(asset);

CREATE INDEX IF NOT EXISTS idx_ai_candles_timestamp ON ai_historical_candles(timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_ai_candles_asset_timestamp ON ai_historical_candles(asset, timestamp DESC);


ALTER TABLE ai_historical_candles ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Authenticated users can read ai candles"
  ON ai_historical_candles FOR SELECT
  TO authenticated
  USING (true);


CREATE POLICY "Service role can insert ai candles"
  ON ai_historical_candles FOR INSERT
  TO service_role
  WITH CHECK (true);


CREATE POLICY "Service role can update ai candles"
  ON ai_historical_candles FOR UPDATE
  TO service_role
  USING (true)
  WITH CHECK (true);


CREATE TABLE IF NOT EXISTS ai_analysis_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset text NOT NULL,
  analysis_type text NOT NULL DEFAULT 'full_180d',
  analysis_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  candles_analyzed integer NOT NULL DEFAULT 0,
  last_candle_timestamp timestamptz,
  model_used text NOT NULL DEFAULT 'gpt-4o-mini',
  created_at timestamptz DEFAULT now(),
  CONSTRAINT valid_analysis_type CHECK (analysis_type IN ('full_180d', 'incremental'))
);


CREATE INDEX IF NOT EXISTS idx_ai_cache_asset ON ai_analysis_cache(asset);

CREATE INDEX IF NOT EXISTS idx_ai_cache_asset_type ON ai_analysis_cache(asset, analysis_type);


ALTER TABLE ai_analysis_cache ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Authenticated users can read ai analysis cache"
  ON ai_analysis_cache FOR SELECT
  TO authenticated
  USING (true);


CREATE POLICY "Service role can insert ai analysis cache"
  ON ai_analysis_cache FOR INSERT
  TO service_role
  WITH CHECK (true);


CREATE POLICY "Service role can update ai analysis cache"
  ON ai_analysis_cache FOR UPDATE
  TO service_role
  USING (true)
  WITH CHECK (true);


CREATE POLICY "Service role can delete ai analysis cache"
  ON ai_analysis_cache FOR DELETE
  TO service_role
  USING (true);


CREATE TABLE IF NOT EXISTS ai_analysis_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  progress_pct integer NOT NULL DEFAULT 0,
  message text DEFAULT '',
  triggered_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at timestamptz DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT valid_ai_status CHECK (status IN ('pending', 'fetching_candles', 'computing_indicators', 'analyzing_ai', 'completed', 'failed'))
);


CREATE INDEX IF NOT EXISTS idx_ai_status_asset ON ai_analysis_status(asset);


ALTER TABLE ai_analysis_status ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Authenticated users can read ai analysis status"
  ON ai_analysis_status FOR SELECT
  TO authenticated
  USING (true);


CREATE POLICY "Service role can manage ai analysis status"
  ON ai_analysis_status FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

;
