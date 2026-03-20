/*
  # Add function to deactivate expired markets based on real time

  1. New Functions
    - `deactivate_expired_markets` - Marks markets as inactive when their actual expiration time
      (polled_at + time_left seconds) has passed, regardless of the stale time_left snapshot value

  2. Important Notes
    - Fixes the bug where 5-minute markets with small positive time_left values remain visible
      after expiration because the stored time_left is never decremented
    - Uses real-time calculation: polled_at + (time_left * interval '1 second') <= now()
*/

CREATE OR REPLACE FUNCTION deactivate_expired_markets()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
AS $$
  UPDATE live_market_data
  SET is_active = false
  WHERE is_active = true
    AND polled_at IS NOT NULL
    AND time_left IS NOT NULL
    AND (polled_at + (time_left * interval '1 second')) <= now();

$$;

;
