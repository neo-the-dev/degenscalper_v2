/*
  # Model Simulated Runtime Fees And Reconcile Balances

  1. Extend `trading_fees.status` to support `simulated`
  2. Backfill missing modeled buy/sell fees for dry-run and shadow trades
  3. Recompute fee-paid and net P&L using transferred + simulated fees
  4. Reconcile stored dry-run and shadow available balances from trade history
*/

ALTER TABLE trading_fees
  DROP CONSTRAINT IF EXISTS trading_fees_status_check;

ALTER TABLE trading_fees
  ADD CONSTRAINT trading_fees_status_check
  CHECK (status IN ('pending', 'transferred', 'failed', 'skipped', 'simulated'));

WITH runtime_trades AS (
  SELECT
    t.*,
    COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) AS resolved_runtime_mode
  FROM trades t
)
INSERT INTO trading_fees (
  user_id,
  trade_id,
  position_id,
  fee_type,
  fee_amount,
  fee_percentage,
  base_amount,
  is_dry_run,
  runtime_mode,
  status,
  created_at
)
SELECT
  t.user_id,
  t.id,
  t.position_id,
  'buy',
  ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6),
  0.001,
  ((t.price / 100.0) * t.quantity),
  true,
  t.resolved_runtime_mode,
  'simulated',
  COALESCE(t.created_at, now())
FROM runtime_trades t
LEFT JOIN trading_fees tf
  ON tf.trade_id = t.id
 AND tf.fee_type = 'buy'
WHERE t.resolved_runtime_mode IN ('dry_run', 'shadow')
  AND t.side = 'BUY'
  AND tf.id IS NULL;

WITH runtime_trades AS (
  SELECT
    t.*,
    COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) AS resolved_runtime_mode
  FROM trades t
)
INSERT INTO trading_fees (
  user_id,
  trade_id,
  position_id,
  fee_type,
  fee_amount,
  fee_percentage,
  base_amount,
  is_dry_run,
  runtime_mode,
  status,
  created_at
)
SELECT
  t.user_id,
  t.id,
  t.position_id,
  'sell',
  ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6),
  0.001,
  ((t.price / 100.0) * t.quantity),
  true,
  t.resolved_runtime_mode,
  'simulated',
  COALESCE(t.created_at, now())
FROM runtime_trades t
LEFT JOIN trading_fees tf
  ON tf.trade_id = t.id
 AND tf.fee_type = 'sell'
WHERE t.resolved_runtime_mode IN ('dry_run', 'shadow')
  AND t.side = 'SELL'
  AND tf.id IS NULL;

UPDATE trades t
SET fee_paid = COALESCE((
  SELECT SUM(tf.fee_amount)
  FROM trading_fees tf
  WHERE tf.trade_id = t.id
    AND tf.fee_type = 'buy'
    AND tf.status IN ('transferred', 'simulated')
), 0)
WHERE t.side = 'BUY';

UPDATE trades t
SET fee_paid = COALESCE((
  SELECT SUM(tf.fee_amount)
  FROM trading_fees tf
  WHERE tf.position_id = t.position_id
    AND tf.fee_type IN ('buy', 'sell')
    AND tf.status IN ('transferred', 'simulated')
), 0)
WHERE t.side IN ('SELL', 'SETTLE')
  AND t.position_id IS NOT NULL;

UPDATE positions p
SET profit_loss = (
  ((COALESCE(p.exit_price, p.current_price, p.entry_price) / 100.0) * p.quantity)
  - ((p.entry_price / 100.0) * p.quantity)
  - COALESCE((
      SELECT SUM(tf.fee_amount)
      FROM trading_fees tf
      WHERE tf.position_id = p.id
        AND tf.fee_type IN ('buy', 'sell')
        AND tf.status IN ('transferred', 'simulated')
    ), 0)
)
WHERE p.is_active = false
  AND p.exit_price IS NOT NULL;

UPDATE trades t
SET profit_loss = (
  ((t.price / 100.0) * t.quantity)
  - ((p.entry_price / 100.0) * p.quantity)
  - COALESCE((
      SELECT SUM(tf.fee_amount)
      FROM trading_fees tf
      WHERE tf.position_id = p.id
        AND tf.fee_type IN ('buy', 'sell')
        AND tf.status IN ('transferred', 'simulated')
    ), 0)
)
FROM positions p
WHERE t.position_id = p.id
  AND t.side IN ('SELL', 'SETTLE');

WITH trade_deltas AS (
  SELECT
    tc.user_id,
    COALESCE((tc.config_data->'mode'->>'dry_run_initial_balance')::numeric, 1000) AS dry_initial_balance,
    COALESCE((tc.config_data->'mode'->>'shadow_initial_balance')::numeric, 1000) AS shadow_initial_balance,
    COALESCE(SUM(
      CASE
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'dry_run' AND t.side = 'BUY'
          THEN -((t.price / 100.0) * t.quantity) - ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6)
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'dry_run' AND t.side = 'SELL'
          THEN ((t.price / 100.0) * t.quantity) - ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6)
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'dry_run' AND t.side = 'SETTLE'
          THEN ((t.price / 100.0) * t.quantity)
        ELSE 0
      END
    ), 0) AS dry_available_delta,
    COALESCE(SUM(
      CASE
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'shadow' AND t.side = 'BUY'
          THEN -((t.price / 100.0) * t.quantity) - ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6)
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'shadow' AND t.side = 'SELL'
          THEN ((t.price / 100.0) * t.quantity) - ROUND((((t.price / 100.0) * t.quantity) * 0.001)::numeric, 6)
        WHEN COALESCE(t.runtime_mode, CASE WHEN t.is_dry_run THEN 'dry_run' ELSE 'live' END) = 'shadow' AND t.side = 'SETTLE'
          THEN ((t.price / 100.0) * t.quantity)
        ELSE 0
      END
    ), 0) AS shadow_available_delta
  FROM trading_configs tc
  LEFT JOIN trades t
    ON t.user_id = tc.user_id
  GROUP BY tc.user_id, tc.config_data
)
UPDATE trading_configs tc
SET config_data = jsonb_set(
  jsonb_set(
    COALESCE(tc.config_data, '{}'::jsonb),
    '{mode,current_dry_balance}',
    to_jsonb(GREATEST(0, td.dry_initial_balance + td.dry_available_delta)),
    true
  ),
  '{mode,current_shadow_balance}',
  to_jsonb(GREATEST(0, td.shadow_initial_balance + td.shadow_available_delta)),
  true
)
FROM trade_deltas td
WHERE td.user_id = tc.user_id;
