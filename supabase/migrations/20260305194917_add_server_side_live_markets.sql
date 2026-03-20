/*
  # Server-Side Live Market Polling System

  ## Overview
  This migration creates the infrastructure for 24/7 server-side market data polling
  that syncs across all user devices in real-time.

  ## New Tables

  ### 1. `bot_sessions`
  Tracks which users have active trading bots running
  - `id` (uuid, primary key)
  - `user_id` (uuid, references auth.users)
  - `is_active` (boolean) - Whether bot is currently running
  - `started_at` (timestamptz) - When bot was started
  - `stopped_at` (timestamptz) - When bot was stopped (null if running)
  - `config_snapshot` (jsonb) - Snapshot of config at start time
  - `enabled_assets` (text[]) - Array of enabled assets (BTC, ETH, etc)
  - `enabled_market_types` (text[]) - Array of enabled intervals (15M, 1H, 4H)
  - `last_poll_at` (timestamptz) - Last time worker polled for this session
  - `created_at` (timestamptz)
  - `updated_at` (timestamptz)

  ### 2. `live_market_data`
  Stores real-time market analysis data per user session
  - `id` (uuid, primary key)
  - `user_id` (uuid, references auth.users)
  - `bot_session_id` (uuid, references bot_sessions)
  - `market_id` (text) - Polymarket condition ID
  - `asset` (text) - BTC, ETH, SOL, XRP
  - `market_type` (text) - 15M, 1H, 4H
  - `direction` (text) - UP or DOWN
  - `question` (text) - Market question
  - `up_price` (numeric) - UP price in cents
  - `down_price` (numeric) - DOWN price in cents
  - `crypto_price` (numeric) - Current crypto price
  - `target_price` (numeric) - Price to beat
  - `percent_diff` (numeric) - % difference from target
  - `time_left` (integer) - Seconds until market closes
  - `is_active` (boolean) - Whether market is still active
  - `buy_signal` (boolean) - Buy signal triggered
  - `sell_signal` (boolean) - Sell signal triggered
  - `reversal_prob` (numeric) - Probability of reversal
  - `raw_data` (jsonb) - Full market analysis data
  - `polled_at` (timestamptz) - When this data was fetched
  - `created_at` (timestamptz)
  - `updated_at` (timestamptz)

  ### 3. `market_poll_log`
  Tracks polling activity for debugging and monitoring
  - `id` (uuid, primary key)
  - `poll_batch_id` (uuid) - Groups polls from same cycle
  - `active_sessions_count` (integer) - How many active sessions
  - `markets_polled` (integer) - Total markets polled
  - `success_count` (integer) - Successful polls
  - `error_count` (integer) - Failed polls
  - `duration_ms` (integer) - How long polling took
  - `errors` (jsonb) - Any errors encountered
  - `polled_at` (timestamptz)

  ## Security
  - Enable RLS on all tables
  - Users can only read their own data
  - Only Edge Functions can insert/update (via service role)

  ## Indexes
  - Index on user_id for fast lookups
  - Index on bot_session_id for fast joins
  - Index on is_active for filtering active bots
  - Index on polled_at for time-based queries

  ## Realtime
  - Enable realtime on live_market_data for instant sync
*/

-- Create bot_sessions table
CREATE TABLE IF NOT EXISTS bot_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  started_at timestamptz DEFAULT now() NOT NULL,
  stopped_at timestamptz,
  config_snapshot jsonb,
  enabled_assets text[] DEFAULT '{}',
  enabled_market_types text[] DEFAULT '{}',
  last_poll_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);


-- Create live_market_data table
CREATE TABLE IF NOT EXISTS live_market_data (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  bot_session_id uuid REFERENCES bot_sessions(id) ON DELETE CASCADE NOT NULL,
  market_id text NOT NULL,
  asset text NOT NULL,
  market_type text NOT NULL,
  direction text NOT NULL,
  question text,
  up_price numeric DEFAULT 0,
  down_price numeric DEFAULT 0,
  crypto_price numeric DEFAULT 0,
  target_price numeric DEFAULT 0,
  percent_diff numeric DEFAULT 0,
  time_left integer DEFAULT 0,
  is_active boolean DEFAULT true,
  buy_signal boolean DEFAULT false,
  sell_signal boolean DEFAULT false,
  reversal_prob numeric DEFAULT 0,
  raw_data jsonb,
  polled_at timestamptz DEFAULT now() NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);


-- Create market_poll_log table
CREATE TABLE IF NOT EXISTS market_poll_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_batch_id uuid DEFAULT gen_random_uuid() NOT NULL,
  active_sessions_count integer DEFAULT 0,
  markets_polled integer DEFAULT 0,
  success_count integer DEFAULT 0,
  error_count integer DEFAULT 0,
  duration_ms integer DEFAULT 0,
  errors jsonb,
  polled_at timestamptz DEFAULT now() NOT NULL
);


-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_bot_sessions_user_id ON bot_sessions(user_id);

CREATE INDEX IF NOT EXISTS idx_bot_sessions_is_active ON bot_sessions(is_active) WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_bot_sessions_last_poll ON bot_sessions(last_poll_at);


CREATE INDEX IF NOT EXISTS idx_live_market_data_user_id ON live_market_data(user_id);

CREATE INDEX IF NOT EXISTS idx_live_market_data_session_id ON live_market_data(bot_session_id);

CREATE INDEX IF NOT EXISTS idx_live_market_data_polled_at ON live_market_data(polled_at DESC);

CREATE INDEX IF NOT EXISTS idx_live_market_data_market_id ON live_market_data(market_id);


CREATE INDEX IF NOT EXISTS idx_market_poll_log_polled_at ON market_poll_log(polled_at DESC);

CREATE INDEX IF NOT EXISTS idx_market_poll_log_batch_id ON market_poll_log(poll_batch_id);


-- Enable Row Level Security
ALTER TABLE bot_sessions ENABLE ROW LEVEL SECURITY;

ALTER TABLE live_market_data ENABLE ROW LEVEL SECURITY;

ALTER TABLE market_poll_log ENABLE ROW LEVEL SECURITY;


-- RLS Policies for bot_sessions
CREATE POLICY "Users can view own bot sessions"
  ON bot_sessions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own bot sessions"
  ON bot_sessions FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own bot sessions"
  ON bot_sessions FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- RLS Policies for live_market_data
CREATE POLICY "Users can view own live market data"
  ON live_market_data FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


-- RLS Policies for market_poll_log (admin only for now)
CREATE POLICY "Admins can view poll logs"
  ON market_poll_log FOR SELECT
  TO authenticated
  USING (false);
 -- Will enable for admins later

-- Enable Realtime for live_market_data
ALTER PUBLICATION supabase_realtime ADD TABLE live_market_data;


-- Create function to update updated_at timestamp
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();

  RETURN NEW;

END;

$$ LANGUAGE plpgsql;


-- Create triggers for updated_at
CREATE TRIGGER update_bot_sessions_updated_at
  BEFORE UPDATE ON bot_sessions
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();


CREATE TRIGGER update_live_market_data_updated_at
  BEFORE UPDATE ON live_market_data
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

;
