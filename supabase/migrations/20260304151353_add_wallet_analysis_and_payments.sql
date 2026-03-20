/*
  # Add Wallet Analysis and Payment Tracking

  1. New Tables
    - `wallet_analyses`
      - Stores wallet analysis results
      - One-time payment unlocks forever access
    - `analysis_payments`
      - Tracks ChangeNOW payment transactions
      - Real-time payment status updates
    
  2. Security
    - Enable RLS on all tables
    - Users can only access their own analyses and payments
*/

-- Wallet analyses table
CREATE TABLE IF NOT EXISTS wallet_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  wallet_address text NOT NULL,
  analysis_data jsonb NOT NULL,
  csv_data text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE wallet_analyses ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own wallet analyses"
  ON wallet_analyses FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own wallet analyses"
  ON wallet_analyses FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own wallet analyses"
  ON wallet_analyses FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- Payment tracking table
CREATE TABLE IF NOT EXISTS analysis_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  changenow_id text UNIQUE,
  payment_status text DEFAULT 'waiting',
  from_currency text NOT NULL,
  from_amount numeric NOT NULL,
  to_currency text DEFAULT 'sol',
  to_amount numeric,
  deposit_address text,
  payment_received boolean DEFAULT false,
  expires_at timestamptz,
  metadata jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE analysis_payments ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own payments"
  ON analysis_payments FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own payments"
  ON analysis_payments FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own payments"
  ON analysis_payments FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


-- Add payment status field to users table if not exists
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'users' AND column_name = 'analysis_paid'
  ) THEN
    ALTER TABLE users ADD COLUMN analysis_paid boolean DEFAULT false;

  END IF;

END $$;


-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_wallet_analyses_user_id ON wallet_analyses(user_id);

CREATE INDEX IF NOT EXISTS idx_wallet_analyses_wallet_address ON wallet_analyses(wallet_address);

CREATE INDEX IF NOT EXISTS idx_analysis_payments_user_id ON analysis_payments(user_id);

CREATE INDEX IF NOT EXISTS idx_analysis_payments_changenow_id ON analysis_payments(changenow_id);

CREATE INDEX IF NOT EXISTS idx_analysis_payments_status ON analysis_payments(payment_status);

;
