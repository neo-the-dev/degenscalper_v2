/*
  # Add Platform Fee Wallet Configuration

  1. New Table
    - `platform_config`
      - `id` (uuid, primary key)
      - `fee_wallet_address` (text) - Polygon wallet address for collecting platform fees
      - `fee_percentage` (numeric) - Platform fee percentage (default 0.5%)
      - `network` (text) - Blockchain network (e.g., 'polygon')
      - `created_at` (timestamptz)
      - `updated_at` (timestamptz)

  2. Security
    - Enable RLS on `platform_config` table
    - Add policy for authenticated users to read platform config
    - Only admins can update (future enhancement)

  3. Initial Data
    - Insert default platform fee wallet address
*/

CREATE TABLE IF NOT EXISTS platform_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fee_wallet_address text NOT NULL,
  fee_percentage numeric DEFAULT 0.5,
  network text DEFAULT 'polygon',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE platform_config ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Anyone can read platform config"
  ON platform_config
  FOR SELECT
  TO authenticated
  USING (true);


INSERT INTO platform_config (fee_wallet_address, fee_percentage, network) 
VALUES ('0xaA66F7c7b477f207b65559233ED16952662D3018', 0.5, 'polygon')
ON CONFLICT DO NOTHING;


ALTER TABLE platform_fees ADD COLUMN IF NOT EXISTS platform_wallet_address text;


COMMENT ON TABLE platform_config IS 'Platform-wide configuration including fee collection wallet';

COMMENT ON COLUMN platform_config.fee_wallet_address IS 'Polygon wallet address where platform fees are collected';

COMMENT ON COLUMN platform_config.fee_percentage IS 'Platform fee percentage charged on each trade';
;
