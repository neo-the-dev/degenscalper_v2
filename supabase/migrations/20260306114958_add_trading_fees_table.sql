/*
  # Add Trading Fees Table

  1. New Tables
    - `trading_fees`
      - `id` (uuid, primary key)
      - `user_id` (uuid, references auth.users)
      - `trade_id` (uuid, references trades, nullable)
      - `position_id` (uuid, references positions, nullable)
      - `fee_type` (text) - 'buy', 'sell', or 'claim'
      - `fee_amount` (numeric) - amount in USDC
      - `fee_percentage` (numeric) - the percentage applied (0.001 = 0.1%)
      - `base_amount` (numeric) - the base amount the fee was calculated on
      - `fee_wallet` (text) - the destination wallet for the fee
      - `is_dry_run` (boolean) - whether this is paper trading
      - `status` (text) - 'pending', 'transferred', 'failed'
      - `created_at` (timestamptz)
      - `transferred_at` (timestamptz, nullable)
      - `tx_hash` (text, nullable) - blockchain transaction hash

  2. Security
    - Enable RLS on `trading_fees` table
    - Add policies for users to read their own fees
*/

CREATE TABLE IF NOT EXISTS trading_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trade_id uuid REFERENCES trades(id) ON DELETE SET NULL,
  position_id uuid REFERENCES positions(id) ON DELETE SET NULL,
  fee_type text NOT NULL CHECK (fee_type IN ('buy', 'sell', 'claim')),
  fee_amount numeric NOT NULL DEFAULT 0,
  fee_percentage numeric NOT NULL DEFAULT 0.001,
  base_amount numeric NOT NULL DEFAULT 0,
  fee_wallet text NOT NULL DEFAULT '0x41f5e6524a26d026c49aeb11294c60c2f339b834',
  is_dry_run boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'transferred', 'failed', 'skipped')),
  created_at timestamptz DEFAULT now(),
  transferred_at timestamptz,
  tx_hash text
);


ALTER TABLE trading_fees ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own fees"
  ON trading_fees
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Service role can insert fees"
  ON trading_fees
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX idx_trading_fees_user_id ON trading_fees(user_id);

CREATE INDEX idx_trading_fees_status ON trading_fees(status);

CREATE INDEX idx_trading_fees_created_at ON trading_fees(created_at DESC);

;
