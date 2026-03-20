/*
  # Add missing columns required by the trading worker

  1. Modified Tables
    - `positions`
      - `is_dry_run` (boolean) - whether this is a paper trade
      - `order_id` (text) - unique order identifier
      - `exit_price` (numeric) - exit price when position is closed
      - `profit_loss` (numeric) - realized profit/loss
      - `closed_at` (timestamptz) - when position was closed
      - `settled` (boolean) - whether market has settled
      - `won` (boolean) - whether the bet was won at settlement
    - `trades`
      - `side` (text) - BUY or SELL
      - `price` (numeric) - execution price
      - `order_id` (text) - unique order identifier
      - `trigger_index` (integer) - which trigger fired
      - `is_dry_run` (boolean) - whether this is a paper trade
      - `position_id` (uuid) - reference to the position

  2. Security
    - No RLS changes needed, existing policies cover these columns

  3. Notes
    - These columns are required by the trading-worker edge function
    - All columns have safe defaults to avoid breaking existing data
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'is_dry_run'
  ) THEN
    ALTER TABLE positions ADD COLUMN is_dry_run boolean DEFAULT true;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'order_id'
  ) THEN
    ALTER TABLE positions ADD COLUMN order_id text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'exit_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN exit_price numeric;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'profit_loss'
  ) THEN
    ALTER TABLE positions ADD COLUMN profit_loss numeric DEFAULT 0;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'closed_at'
  ) THEN
    ALTER TABLE positions ADD COLUMN closed_at timestamptz;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'settled'
  ) THEN
    ALTER TABLE positions ADD COLUMN settled boolean DEFAULT false;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'won'
  ) THEN
    ALTER TABLE positions ADD COLUMN won boolean;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'side'
  ) THEN
    ALTER TABLE trades ADD COLUMN side text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'price'
  ) THEN
    ALTER TABLE trades ADD COLUMN price numeric;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'order_id'
  ) THEN
    ALTER TABLE trades ADD COLUMN order_id text;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'trigger_index'
  ) THEN
    ALTER TABLE trades ADD COLUMN trigger_index integer;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'is_dry_run'
  ) THEN
    ALTER TABLE trades ADD COLUMN is_dry_run boolean DEFAULT true;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'position_id'
  ) THEN
    ALTER TABLE trades ADD COLUMN position_id uuid;

  END IF;

END $$;

;
