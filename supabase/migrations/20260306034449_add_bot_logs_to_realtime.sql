/*
  # Add bot_logs table to Supabase Realtime

  1. Changes
    - Add `bot_logs` table to `supabase_realtime` publication
    - Add `ai_analysis_status` table to `supabase_realtime` publication
    - Add `ai_analysis_cache` table to `supabase_realtime` publication
    
  2. Notes
    - Enables real-time subscriptions for live log updates
    - Enables real-time subscriptions for AI analysis status updates
    - Users no longer need to refresh to see new logs
*/

ALTER PUBLICATION supabase_realtime ADD TABLE bot_logs;

ALTER PUBLICATION supabase_realtime ADD TABLE ai_analysis_status;

ALTER PUBLICATION supabase_realtime ADD TABLE ai_analysis_cache;

;
