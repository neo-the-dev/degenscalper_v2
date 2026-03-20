/*
  # Add AI Reversal Probability to Live Market Data

  1. Changes
    - Add `ai_reversal_prob` column to `live_market_data` table
    - This stores the AI-enhanced reversal probability alongside the heuristic one
    - Add `ai_analysis_summary` column for a brief AI reasoning text

  2. Important Notes
    - Existing `reversal_prob` column keeps the heuristic calculation
    - `ai_reversal_prob` blends AI historical analysis with live indicators
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'live_market_data' AND column_name = 'ai_reversal_prob'
  ) THEN
    ALTER TABLE live_market_data ADD COLUMN ai_reversal_prob numeric;

  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'live_market_data' AND column_name = 'ai_analysis_summary'
  ) THEN
    ALTER TABLE live_market_data ADD COLUMN ai_analysis_summary text;

  END IF;

END $$;

;
