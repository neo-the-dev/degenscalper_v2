/*
  # Add Analysis Rate Limiting

  1. Changes
    - Add `last_analysis_at` column to `wallet_analyses` table to track when user last ran analysis
    - Create function to check rate limit (5 minutes cooldown)
  
  2. Purpose
    - Remove payment gate for wallet analysis
    - Implement 5-minute cooldown between analyses per user
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'wallet_analyses' AND column_name = 'last_analysis_at'
  ) THEN
    ALTER TABLE wallet_analyses ADD COLUMN last_analysis_at timestamptz DEFAULT now();

  END IF;

END $$;


CREATE OR REPLACE FUNCTION check_analysis_rate_limit(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_last_analysis timestamptz;

  v_cooldown_seconds integer := 300;

  v_seconds_remaining integer;

BEGIN
  SELECT MAX(created_at) INTO v_last_analysis
  FROM wallet_analyses
  WHERE user_id = p_user_id;

  
  IF v_last_analysis IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'seconds_remaining', 0
    );

  END IF;

  
  v_seconds_remaining := GREATEST(0, 
    v_cooldown_seconds - EXTRACT(EPOCH FROM (now() - v_last_analysis))::integer
  );

  
  RETURN jsonb_build_object(
    'allowed', v_seconds_remaining <= 0,
    'seconds_remaining', v_seconds_remaining,
    'last_analysis_at', v_last_analysis
  );

END;

$$;
;
