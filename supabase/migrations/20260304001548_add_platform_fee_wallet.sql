/*
  # Add Platform Fee Wallet Configuration

  1. New Table
    - `platform_config`
      - `id` (uuid, primary key) - Config identifier
      - `fee_wallet_address` (text) - Ethereum address for collecting platform fees
      - `fee_percentage` (numeric) - Platform fee percentage (default 0.5%)
      - `updated_at` (timestamptz) - Last update timestamp

  2. Security
    - Enable RLS on platform_config table
    - Allow all authenticated users to read config (needed for fee address)
    - Only admins can update (enforced at application layer)

  3. Initial Data
    - Set fee wallet address to 0x7820F59Dc4695030970F3B68DA1Ee6c6Dd81880b
    - Set fee percentage to 0.5%
*/

-- Create platform config table
CREATE TABLE IF NOT EXISTS platform_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fee_wallet_address text NOT NULL,
  fee_percentage numeric NOT NULL DEFAULT 0.5,
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE platform_config ENABLE ROW LEVEL SECURITY;


-- Allow all authenticated users to read platform config
CREATE POLICY "All users can view platform config"
  ON platform_config FOR SELECT
  TO authenticated
  USING (true);


-- Insert default platform configuration
INSERT INTO platform_config (fee_wallet_address, fee_percentage)
VALUES ('0x7820F59Dc4695030970F3B68DA1Ee6c6Dd81880b', 0.5)
ON CONFLICT DO NOTHING;
;
