/*
  # Add Disclaimer Acceptance Tracking

  1. Changes
    - Add `accepted_disclaimer` column to `users` table to track if users have accepted the risk disclaimer
    - Defaults to false for new users
    
  2. Purpose
    - Track first-time user disclaimer acceptance
    - Ensure users acknowledge trading risks before using the platform
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'users' AND column_name = 'accepted_disclaimer'
  ) THEN
    ALTER TABLE users ADD COLUMN accepted_disclaimer boolean DEFAULT false;

  END IF;

END $$;

;
