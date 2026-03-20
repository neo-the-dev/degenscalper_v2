/*
  # Add Historical Analysis Table

  1. New Table
    - `historical_analysis`
      - `id` (uuid, primary key)
      - `user_id` (uuid, references users)
      - `asset` (text) - BTC, ETH, SOL, XRP
      - `analysis_date` (timestamptz) - when analysis was performed
      - `days_analyzed` (integer) - number of days of historical data
      - `data_points` (integer) - total data points analyzed
      - `reversal_probabilities` (jsonb) - computed reversal probability data
      - `status` (text) - 'pending', 'in_progress', 'completed', 'failed'
      - `created_at` (timestamptz)
      - `completed_at` (timestamptz)

  2. Security
    - Enable RLS
    - Add policies for authenticated users
*/

CREATE TABLE IF NOT EXISTS historical_analysis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  asset text NOT NULL,
  analysis_date timestamptz DEFAULT now(),
  days_analyzed integer NOT NULL DEFAULT 180,
  data_points integer DEFAULT 0,
  reversal_probabilities jsonb DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT valid_status CHECK (status IN ('pending', 'in_progress', 'completed', 'failed'))
);


CREATE INDEX IF NOT EXISTS idx_historical_analysis_user ON historical_analysis(user_id);

CREATE INDEX IF NOT EXISTS idx_historical_analysis_asset ON historical_analysis(asset);


ALTER TABLE historical_analysis ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own historical analysis"
  ON historical_analysis FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own historical analysis"
  ON historical_analysis FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own historical analysis"
  ON historical_analysis FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

;
