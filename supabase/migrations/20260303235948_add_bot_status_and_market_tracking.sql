/*
  # Add Bot Status and Market Tracking

  1. Changes to trading_configs
    - Add `analysis_status` (text) - tracks if historical analysis is complete
    - Add `analysis_completed_at` (timestamptz) - when analysis was completed
    - Add `last_cycle_id` (text) - prevents trading in already-active cycles
    - Add `next_market_opens_at` (timestamptz) - when next market opens

  2. New Table: market_cycles
    - `id` (uuid, primary key)
    - `user_id` (uuid, foreign key)
    - `asset` (text) - BTC, ETH, SOL, XRP
    - `market_type` (text) - 5m, 15m, 1h, 4h
    - `cycle_start` (timestamptz)
    - `cycle_end` (timestamptz)
    - `is_active` (boolean)
    - `was_analyzed` (boolean) - true if bot analyzed this cycle
    - `traded` (boolean) - true if bot traded in this cycle
    - `created_at` (timestamptz)

  3. Security
    - Enable RLS on market_cycles table
    - Add policies for authenticated users to manage their own cycles
*/

-- Add new columns to trading_configs
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'analysis_status'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN analysis_status text DEFAULT 'pending';

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'analysis_completed_at'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN analysis_completed_at timestamptz;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'last_cycle_id'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN last_cycle_id text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'next_market_opens_at'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN next_market_opens_at timestamptz;

  END IF;

END $$;


-- Create market_cycles table
CREATE TABLE IF NOT EXISTS market_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  asset text NOT NULL,
  market_type text NOT NULL,
  cycle_start timestamptz NOT NULL,
  cycle_end timestamptz NOT NULL,
  is_active boolean DEFAULT true,
  was_analyzed boolean DEFAULT false,
  traded boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);


-- Enable RLS
ALTER TABLE market_cycles ENABLE ROW LEVEL SECURITY;


-- RLS Policies for market_cycles
CREATE POLICY "Users can view own market cycles"
  ON market_cycles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own market cycles"
  ON market_cycles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own market cycles"
  ON market_cycles FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can delete own market cycles"
  ON market_cycles FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);


-- Create index for faster queries
CREATE INDEX IF NOT EXISTS idx_market_cycles_user_active 
  ON market_cycles(user_id, is_active);


CREATE INDEX IF NOT EXISTS idx_market_cycles_asset_type 
  ON market_cycles(asset, market_type, cycle_start);

;
