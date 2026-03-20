/*
  # Add Historical Analysis Tracking

  1. New Tables
    - `historical_analysis`
      - Tracks 180-day historical data analysis per user
      - Records when analysis was performed
      - Stores analysis results and market cycles
  
  2. Changes
    - Add `analysis_completed` to trading_configs
    - Add `last_analysis_date` to trading_configs
    - Add `active_cycles_on_start` jsonb field to track cycles active when bot started
  
  3. Security
    - Enable RLS on historical_analysis table
    - Add policies for authenticated users to manage their own analysis data
*/

-- Add analysis tracking to trading_configs
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'analysis_completed'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN analysis_completed boolean DEFAULT false;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'last_analysis_date'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN last_analysis_date timestamptz;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'active_cycles_on_start'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN active_cycles_on_start jsonb DEFAULT '[]'::jsonb;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'bot_started_at'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN bot_started_at timestamptz;

  END IF;

END $$;


-- Create historical_analysis table
CREATE TABLE IF NOT EXISTS historical_analysis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  analysis_start_date timestamptz NOT NULL,
  analysis_end_date timestamptz NOT NULL,
  days_analyzed integer NOT NULL,
  market_types text[] NOT NULL,
  assets text[] NOT NULL,
  total_cycles_analyzed integer DEFAULT 0,
  reversal_probabilities jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE historical_analysis ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own analysis"
  ON historical_analysis FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own analysis"
  ON historical_analysis FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own analysis"
  ON historical_analysis FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can delete own analysis"
  ON historical_analysis FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

;
