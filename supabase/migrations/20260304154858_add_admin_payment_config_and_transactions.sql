-- Admin Payment Configuration and User Transactions
-- 
-- 1. New Tables
--    - admin_payment_config: Stores ChangeNOW API key and wallet addresses (admin only)
--    - user_transactions: Tracks payment transactions and unlock status
-- 
-- 2. Security
--    - Enable RLS on both tables
--    - Admin config is read-only for authenticated users
--    - Users can only see their own transactions

CREATE TABLE IF NOT EXISTS admin_payment_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  changenow_api_key text NOT NULL,
  sol_wallet_address text NOT NULL,
  matic_wallet_address text NOT NULL,
  analysis_price_usd numeric DEFAULT 40.00,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE admin_payment_config ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Anyone can read admin payment config"
  ON admin_payment_config FOR SELECT
  TO authenticated
  USING (true);


CREATE TABLE IF NOT EXISTS user_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  changenow_transaction_id text UNIQUE,
  from_currency text NOT NULL,
  to_currency text NOT NULL,
  from_amount numeric,
  to_amount numeric,
  payment_address text,
  status text DEFAULT 'pending',
  analysis_unlocked boolean DEFAULT false,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE user_transactions ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own transactions"
  ON user_transactions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own transactions"
  ON user_transactions FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own transactions"
  ON user_transactions FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX IF NOT EXISTS user_transactions_user_id_idx ON user_transactions(user_id);

CREATE INDEX IF NOT EXISTS user_transactions_status_idx ON user_transactions(status);

CREATE INDEX IF NOT EXISTS user_transactions_changenow_id_idx ON user_transactions(changenow_transaction_id);


INSERT INTO admin_payment_config (changenow_api_key, sol_wallet_address, matic_wallet_address, analysis_price_usd)
VALUES ('YOUR_CHANGENOW_API_KEY_HERE', 'YOUR_SOL_WALLET_HERE', 'YOUR_MATIC_WALLET_HERE', 40.00)
ON CONFLICT DO NOTHING;
;
