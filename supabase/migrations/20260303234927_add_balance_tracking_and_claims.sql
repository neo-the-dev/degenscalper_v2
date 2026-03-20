/*
  # Add Balance Tracking and Winnings Claims

  1. New Tables
    - `balance_history`
      - `id` (uuid, primary key)
      - `user_id` (uuid, foreign key to users)
      - `total_balance` (numeric) - Total balance on Polymarket
      - `available_balance` (numeric) - Available to trade
      - `locked_in_positions` (numeric) - Currently in active positions
      - `unclaimed_winnings` (numeric) - Winnings waiting to be claimed
      - `created_at` (timestamptz)
      
    - `winnings_claims`
      - `id` (uuid, primary key)
      - `user_id` (uuid, foreign key to users)
      - `market_id` (text) - Market where winnings were claimed
      - `amount_claimed` (numeric) - Amount claimed
      - `transaction_hash` (text) - Blockchain transaction hash
      - `claim_type` (text) - 'MANUAL' or 'AUTO'
      - `claimed_at` (timestamptz)
      
    - `auto_claim_settings`
      - `id` (uuid, primary key)
      - `user_id` (uuid, foreign key to users)
      - `enabled` (boolean) - Whether auto-claim is enabled
      - `min_amount` (numeric) - Minimum amount to auto-claim
      - `check_interval_minutes` (integer) - How often to check for claimable winnings
      - `created_at` (timestamptz)
      - `updated_at` (timestamptz)

  2. Security
    - Enable RLS on all tables
    - Add policies for authenticated users to manage their own data

  3. Indexes
    - Add index on user_id for faster queries
    - Add index on created_at for balance history
*/

CREATE TABLE IF NOT EXISTS balance_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  total_balance numeric DEFAULT 0,
  available_balance numeric DEFAULT 0,
  locked_in_positions numeric DEFAULT 0,
  unclaimed_winnings numeric DEFAULT 0,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE balance_history ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own balance history"
  ON balance_history
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own balance history"
  ON balance_history
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX IF NOT EXISTS idx_balance_history_user_id 
  ON balance_history(user_id);


CREATE INDEX IF NOT EXISTS idx_balance_history_created_at 
  ON balance_history(created_at DESC);


CREATE TABLE IF NOT EXISTS winnings_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  market_id text NOT NULL,
  amount_claimed numeric DEFAULT 0,
  transaction_hash text,
  claim_type text DEFAULT 'MANUAL',
  claimed_at timestamptz DEFAULT now()
);


ALTER TABLE winnings_claims ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own claims"
  ON winnings_claims
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own claims"
  ON winnings_claims
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX IF NOT EXISTS idx_winnings_claims_user_id 
  ON winnings_claims(user_id);


CREATE INDEX IF NOT EXISTS idx_winnings_claims_claimed_at 
  ON winnings_claims(claimed_at DESC);


CREATE TABLE IF NOT EXISTS auto_claim_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  enabled boolean DEFAULT true,
  min_amount numeric DEFAULT 10.0,
  check_interval_minutes integer DEFAULT 60,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE auto_claim_settings ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own auto-claim settings"
  ON auto_claim_settings
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own auto-claim settings"
  ON auto_claim_settings
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own auto-claim settings"
  ON auto_claim_settings
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


INSERT INTO auto_claim_settings (user_id, enabled, min_amount, check_interval_minutes)
SELECT id, true, 10.0, 60
FROM users
WHERE NOT EXISTS (
  SELECT 1 FROM auto_claim_settings WHERE auto_claim_settings.user_id = users.id
)
ON CONFLICT (user_id) DO NOTHING;


COMMENT ON TABLE balance_history IS 'Historical record of user Polymarket balances';

COMMENT ON TABLE winnings_claims IS 'Record of all winnings claimed from Polymarket';

COMMENT ON TABLE auto_claim_settings IS 'User settings for automatic winnings claiming';
;
