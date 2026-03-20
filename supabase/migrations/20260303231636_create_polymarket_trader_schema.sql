/*
  # Polymarket Auto-Trading Platform Schema

  1. New Tables
    - `users`
      - `id` (uuid, primary key) - Unique user identifier
      - `email` (text, unique) - User email for authentication
      - `username` (text, unique) - User display name
      - `created_at` (timestamptz) - Account creation timestamp
      - `updated_at` (timestamptz) - Last update timestamp
    
    - `user_wallets`
      - `id` (uuid, primary key) - Unique wallet identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `encrypted_private_key` (text) - Encrypted Ethereum private key
      - `wallet_address` (text) - Ethereum wallet address
      - `created_at` (timestamptz) - Wallet creation timestamp
    
    - `trading_configs`
      - `id` (uuid, primary key) - Unique config identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `config_data` (jsonb) - Full TOML config as JSON
      - `is_active` (boolean) - Whether trading is enabled
      - `dry_run` (boolean) - Paper trading mode
      - `created_at` (timestamptz)
      - `updated_at` (timestamptz)
    
    - `trades`
      - `id` (uuid, primary key) - Unique trade identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `market_id` (text) - Polymarket market identifier
      - `asset` (text) - Asset traded (BTC, ETH, SOL, XRP)
      - `market_type` (text) - Market timeframe (5m, 15m, 1h, 4h)
      - `direction` (text) - Trade direction (UP or DOWN)
      - `entry_price` (numeric) - Price paid in cents
      - `exit_price` (numeric) - Price sold at in cents
      - `quantity` (integer) - Number of contracts
      - `fee_paid` (numeric) - Total fees paid (0.5%)
      - `profit_loss` (numeric) - Net profit/loss
      - `status` (text) - Trade status (OPEN, CLOSED, REDEEMED)
      - `entry_time` (timestamptz) - When trade was opened
      - `exit_time` (timestamptz) - When trade was closed
      - `trigger_type` (text) - Which trigger fired
      - `reversal_prob` (numeric) - Reversal probability at entry
      - `created_at` (timestamptz)
    
    - `positions`
      - `id` (uuid, primary key) - Unique position identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `trade_id` (uuid, foreign key) - Reference to trades table
      - `market_id` (text) - Polymarket market identifier
      - `asset` (text) - Asset being traded
      - `market_type` (text) - Market timeframe
      - `direction` (text) - Position direction
      - `quantity` (integer) - Number of contracts held
      - `entry_price` (numeric) - Average entry price
      - `current_price` (numeric) - Current market price
      - `unrealized_pnl` (numeric) - Unrealized profit/loss
      - `is_active` (boolean) - Whether position is still open
      - `created_at` (timestamptz)
      - `updated_at` (timestamptz)
    
    - `trading_logs`
      - `id` (uuid, primary key) - Unique log identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `log_level` (text) - Level: INFO, WARNING, ERROR, TRADE
      - `message` (text) - Log message
      - `metadata` (jsonb) - Additional structured data
      - `created_at` (timestamptz) - Log timestamp
    
    - `platform_fees`
      - `id` (uuid, primary key) - Unique fee record identifier
      - `user_id` (uuid, foreign key) - Reference to users table
      - `trade_id` (uuid, foreign key) - Reference to trades table
      - `fee_type` (text) - Type: BUY, SELL, REDEEM
      - `amount` (numeric) - Fee amount in USDC
      - `created_at` (timestamptz) - Fee collection timestamp

  2. Security
    - Enable RLS on all tables
    - Add policies for authenticated users to access only their own data
    - Add indexes for performance optimization
*/

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  username text UNIQUE NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE users ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own profile"
  ON users FOR SELECT
  TO authenticated
  USING (auth.uid() = id);


CREATE POLICY "Users can update own profile"
  ON users FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);


-- User wallets table
CREATE TABLE IF NOT EXISTS user_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  encrypted_private_key text NOT NULL,
  wallet_address text NOT NULL,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE user_wallets ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own wallets"
  ON user_wallets FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own wallets"
  ON user_wallets FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


-- Trading configs table
CREATE TABLE IF NOT EXISTS trading_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  config_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean DEFAULT false,
  dry_run boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE trading_configs ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own configs"
  ON trading_configs FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own configs"
  ON trading_configs FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


CREATE POLICY "Users can update own configs"
  ON trading_configs FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());


-- Trades table
CREATE TABLE IF NOT EXISTS trades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  market_id text NOT NULL,
  asset text NOT NULL,
  market_type text NOT NULL,
  direction text NOT NULL,
  entry_price numeric NOT NULL,
  exit_price numeric,
  quantity integer NOT NULL,
  fee_paid numeric DEFAULT 0,
  profit_loss numeric DEFAULT 0,
  status text DEFAULT 'OPEN',
  entry_time timestamptz DEFAULT now(),
  exit_time timestamptz,
  trigger_type text,
  reversal_prob numeric,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE trades ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own trades"
  ON trades FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own trades"
  ON trades FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


CREATE POLICY "Users can update own trades"
  ON trades FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());


-- Positions table
CREATE TABLE IF NOT EXISTS positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  trade_id uuid REFERENCES trades(id) ON DELETE CASCADE,
  market_id text NOT NULL,
  asset text NOT NULL,
  market_type text NOT NULL,
  direction text NOT NULL,
  quantity integer NOT NULL,
  entry_price numeric NOT NULL,
  current_price numeric DEFAULT 0,
  unrealized_pnl numeric DEFAULT 0,
  is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);


ALTER TABLE positions ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own positions"
  ON positions FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own positions"
  ON positions FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


CREATE POLICY "Users can update own positions"
  ON positions FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());


-- Trading logs table
CREATE TABLE IF NOT EXISTS trading_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  log_level text NOT NULL,
  message text NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE trading_logs ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own logs"
  ON trading_logs FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own logs"
  ON trading_logs FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


-- Platform fees table
CREATE TABLE IF NOT EXISTS platform_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  trade_id uuid REFERENCES trades(id) ON DELETE SET NULL,
  fee_type text NOT NULL,
  amount numeric NOT NULL,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE platform_fees ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own fees"
  ON platform_fees FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


CREATE POLICY "Users can insert own fees"
  ON platform_fees FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());


-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_trades_user_id ON trades(user_id);

CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);

CREATE INDEX IF NOT EXISTS idx_positions_user_id ON positions(user_id);

CREATE INDEX IF NOT EXISTS idx_positions_active ON positions(is_active);

CREATE INDEX IF NOT EXISTS idx_logs_user_id_created ON trading_logs(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fees_user_id ON platform_fees(user_id);
;
