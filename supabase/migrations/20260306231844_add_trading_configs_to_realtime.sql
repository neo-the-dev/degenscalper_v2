/*
  # Add trading_configs to Realtime

  1. Changes
    - Adds trading_configs table to the supabase_realtime publication
    - This allows the frontend to subscribe to config changes (especially current_dry_balance updates)
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
    AND tablename = 'trading_configs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE trading_configs;

  END IF;

END $$;

;
