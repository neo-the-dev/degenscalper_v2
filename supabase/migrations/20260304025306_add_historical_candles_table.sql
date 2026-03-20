/*
  # Add Historical Candles and Technical Indicators Table

  1. New Tables
    - `historical_candles`
      - Stores 180 days of historical price data for all assets and timeframes
      - Includes OHLCV (Open, High, Low, Close, Volume) data
      - Stores 10 technical indicators: RSI, MACD (3 values), Bollinger Bands (3 values), EMA, SMA, Stochastic (2 values), ATR, OBV, ADX, CCI
      - Composite unique constraint on user_id, asset, timeframe, and timestamp

  2. Indexes
    - Fast lookup by user, asset, and timeframe
    - Optimized for time-series queries with timestamp index

  3. Security
    - Enable RLS on `historical_candles` table
    - Users can only read/write their own historical data
*/

-- Create historical candles table
CREATE TABLE IF NOT EXISTS historical_candles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  asset text NOT NULL,
  timeframe text NOT NULL,
  timestamp timestamptz NOT NULL,
  open numeric NOT NULL,
  high numeric NOT NULL,
  low numeric NOT NULL,
  close numeric NOT NULL,
  volume numeric NOT NULL DEFAULT 0,
  
  -- Technical Indicators
  rsi numeric,
  macd_line numeric,
  macd_signal numeric,
  macd_histogram numeric,
  bb_upper numeric,
  bb_middle numeric,
  bb_lower numeric,
  ema numeric,
  sma numeric,
  stochastic_k numeric,
  stochastic_d numeric,
  atr numeric,
  obv numeric,
  adx numeric,
  cci numeric,
  
  created_at timestamptz DEFAULT now(),
  
  CONSTRAINT unique_user_asset_timeframe_timestamp UNIQUE (user_id, asset, timeframe, timestamp)
);


-- Create indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_historical_candles_user_asset ON historical_candles(user_id, asset);

CREATE INDEX IF NOT EXISTS idx_historical_candles_timeframe ON historical_candles(timeframe);

CREATE INDEX IF NOT EXISTS idx_historical_candles_timestamp ON historical_candles(timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_historical_candles_user_asset_timeframe ON historical_candles(user_id, asset, timeframe);


-- Enable RLS
ALTER TABLE historical_candles ENABLE ROW LEVEL SECURITY;


-- Policies for historical_candles
CREATE POLICY "Users can read own historical candles"
  ON historical_candles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own historical candles"
  ON historical_candles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own historical candles"
  ON historical_candles FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can delete own historical candles"
  ON historical_candles FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

;
