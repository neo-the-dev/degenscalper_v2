-- Wallet Analysis and Payment Configuration
-- 
-- 1. New Tables
--    - wallet_analyses: Stores wallet analysis results
--    - payment_config: Stores payment wallet addresses and API keys
-- 
-- 2. Security
--    - Enable RLS on both tables
--    - Users can only access their own records

CREATE TABLE IF NOT EXISTS wallet_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  wallet_address text NOT NULL,
  analysis_data jsonb NOT NULL DEFAULT '{}',
  csv_data text,
  total_trades integer DEFAULT 0,
  total_pnl numeric DEFAULT 0,
  win_rate numeric DEFAULT 0,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE wallet_analyses ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own analyses"
  ON wallet_analyses FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own analyses"
  ON wallet_analyses FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can delete own analyses"
  ON wallet_analyses FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);


CREATE TABLE IF NOT EXISTS payment_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL UNIQUE,
  changenow_api_key text,
  sol_wallet_address text,
  poly_wallet_address text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE payment_config ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own payment config"
  ON payment_config FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own payment config"
  ON payment_config FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own payment config"
  ON payment_config FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX IF NOT EXISTS wallet_analyses_user_id_idx ON wallet_analyses(user_id);

CREATE INDEX IF NOT EXISTS wallet_analyses_created_at_idx ON wallet_analyses(created_at DESC);

CREATE INDEX IF NOT EXISTS payment_config_user_id_idx ON payment_config(user_id);
;
