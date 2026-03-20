/*
  # Harden Runtime Accounting And Constraints

  1. Backfill `trading_fees.position_id` from linked trades.
  2. Recompute closed trade/position P&L as net of transferred buy/sell fees.
  3. Prevent duplicate pending/claimed winnings rows per user/condition.
  4. Deduplicate `platform_config` and enforce singleton semantics.
*/

UPDATE public.trading_fees tf
SET position_id = t.position_id
FROM public.trades t
WHERE tf.trade_id = t.id
  AND tf.position_id IS NULL
  AND t.position_id IS NOT NULL;

UPDATE public.trades t
SET fee_paid = COALESCE((
  SELECT SUM(tf.fee_amount)
  FROM public.trading_fees tf
  WHERE tf.trade_id = t.id
    AND tf.status = 'transferred'
), 0)
WHERE t.side = 'BUY';

UPDATE public.positions p
SET profit_loss = ROUND(
  (
    ((COALESCE(p.exit_price, p.current_price, 0) - COALESCE(p.entry_price, 0)) * COALESCE(p.quantity, 0)) / 100.0
  ) - COALESCE((
    SELECT SUM(tf.fee_amount)
    FROM public.trading_fees tf
    WHERE tf.position_id = p.id
      AND tf.status = 'transferred'
      AND tf.fee_type IN ('buy', 'sell')
  ), 0),
  6
)
WHERE p.is_active = false;

UPDATE public.trades t
SET fee_paid = COALESCE((
      SELECT SUM(tf.fee_amount)
      FROM public.trading_fees tf
      WHERE tf.position_id = t.position_id
        AND tf.status = 'transferred'
        AND tf.fee_type IN ('buy', 'sell')
    ), 0),
    profit_loss = ROUND(
      (
        ((COALESCE(t.price, 0) - COALESCE(p.entry_price, 0)) * COALESCE(t.quantity, 0)) / 100.0
      ) - COALESCE((
        SELECT SUM(tf.fee_amount)
        FROM public.trading_fees tf
        WHERE tf.position_id = t.position_id
          AND tf.status = 'transferred'
          AND tf.fee_type IN ('buy', 'sell')
      ), 0),
      6
    )
FROM public.positions p
WHERE t.position_id = p.id
  AND t.side IN ('SELL', 'SETTLE');

CREATE INDEX IF NOT EXISTS idx_trading_fees_position_status
  ON public.trading_fees(position_id, status);

WITH ranked_claims AS (
  SELECT
    ctid,
    row_number() OVER (
      PARTITION BY user_id, condition_id
      ORDER BY
        CASE status
          WHEN 'claimed' THEN 0
          WHEN 'pending' THEN 1
          ELSE 2
        END,
        claimed_at DESC NULLS LAST,
        id DESC
    ) AS rn
  FROM public.winnings_claims
  WHERE condition_id IS NOT NULL
    AND status IN ('pending', 'claimed')
)
DELETE FROM public.winnings_claims wc
USING ranked_claims rc
WHERE wc.ctid = rc.ctid
  AND rc.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_winnings_claims_user_condition_active
  ON public.winnings_claims(user_id, condition_id)
  WHERE condition_id IS NOT NULL
    AND status IN ('pending', 'claimed');

WITH ranked_config AS (
  SELECT
    ctid,
    row_number() OVER (
      ORDER BY updated_at DESC NULLS LAST, id DESC
    ) AS rn
  FROM public.platform_config
)
DELETE FROM public.platform_config pc
USING ranked_config rc
WHERE pc.ctid = rc.ctid
  AND rc.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_config_singleton
  ON public.platform_config ((true));
