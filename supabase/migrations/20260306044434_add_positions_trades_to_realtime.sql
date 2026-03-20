/*
  # Add positions and trades tables to realtime publication

  1. Changes
    - Adds `positions` table to supabase_realtime publication for live balance updates
    - Adds `trades` table to supabase_realtime publication for live balance updates

  2. Important Notes
    - Required so BalanceDisplay can subscribe to position/trade changes
    - Enables real-time locked balance and available balance updates
*/

ALTER PUBLICATION supabase_realtime ADD TABLE positions;

ALTER PUBLICATION supabase_realtime ADD TABLE trades;

;
