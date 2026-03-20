/*
  # Add history snapshot fields and safe history reset function

  1. Positions history snapshots
    - Add entry/exit market snapshot columns needed for accurate CSV exports
    - Persist asset price, reversal probability, and entry time-left values

  2. History reset function
    - Add `reset_user_trade_history()` for authenticated users
    - Deletes only closed trade history, leaving active positions untouched
    - Removes matching trades and fee rows in one transaction
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'entry_asset_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN entry_asset_price numeric;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'exit_asset_price'
  ) THEN
    ALTER TABLE positions ADD COLUMN exit_asset_price numeric;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'entry_reversal_prob'
  ) THEN
    ALTER TABLE positions ADD COLUMN entry_reversal_prob numeric;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'exit_reversal_prob'
  ) THEN
    ALTER TABLE positions ADD COLUMN exit_reversal_prob numeric;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'entry_time_left'
  ) THEN
    ALTER TABLE positions ADD COLUMN entry_time_left integer;
  END IF;
END $$;

COMMENT ON COLUMN positions.entry_asset_price IS 'Underlying asset price at the time the position was opened';
COMMENT ON COLUMN positions.exit_asset_price IS 'Underlying asset price at the time the position was closed or settled';
COMMENT ON COLUMN positions.entry_reversal_prob IS 'Reversal probability snapshot taken at entry';
COMMENT ON COLUMN positions.exit_reversal_prob IS 'Reversal probability snapshot taken at exit';
COMMENT ON COLUMN positions.entry_time_left IS 'Seconds remaining in the market at the time of entry';

CREATE OR REPLACE FUNCTION public.reset_user_trade_history()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  deleted_position_count integer := 0;
  deleted_trade_count integer := 0;
  deleted_fee_count integer := 0;
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  WITH closed_positions AS (
    SELECT id, order_id
    FROM positions
    WHERE user_id = current_user_id
      AND is_active = false
  ),
  trade_ids_to_delete AS (
    SELECT t.id
    FROM trades t
    WHERE t.user_id = current_user_id
      AND (
        t.position_id IN (SELECT id FROM closed_positions)
        OR (
          t.order_id IS NOT NULL
          AND t.order_id IN (
            SELECT order_id
            FROM closed_positions
            WHERE order_id IS NOT NULL
          )
        )
      )
  ),
  deleted_fees AS (
    DELETE FROM trading_fees tf
    WHERE tf.user_id = current_user_id
      AND (
        tf.position_id IN (SELECT id FROM closed_positions)
        OR tf.trade_id IN (SELECT id FROM trade_ids_to_delete)
      )
    RETURNING 1
  ),
  deleted_trades AS (
    DELETE FROM trades t
    WHERE t.id IN (SELECT id FROM trade_ids_to_delete)
    RETURNING 1
  ),
  deleted_positions AS (
    DELETE FROM positions p
    WHERE p.id IN (SELECT id FROM closed_positions)
    RETURNING 1
  )
  SELECT
    COALESCE((SELECT COUNT(*) FROM deleted_positions), 0),
    COALESCE((SELECT COUNT(*) FROM deleted_trades), 0),
    COALESCE((SELECT COUNT(*) FROM deleted_fees), 0)
  INTO deleted_position_count, deleted_trade_count, deleted_fee_count;

  RETURN jsonb_build_object(
    'positions_deleted', deleted_position_count,
    'trades_deleted', deleted_trade_count,
    'fees_deleted', deleted_fee_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.reset_user_trade_history() TO authenticated;
