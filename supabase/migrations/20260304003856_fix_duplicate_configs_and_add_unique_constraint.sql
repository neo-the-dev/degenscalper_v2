/*
  # Fix Duplicate Configs and Add Unique Constraint

  1. Changes
    - Delete duplicate trading_configs rows, keeping only the most recent one per user
    - Add unique constraint on trading_configs.user_id
    - This ensures each user can only have ONE config row
    
  2. Why This Matters
    - Fixes the config save bug where UPDATE was failing silently
    - Allows the frontend to use UPSERT (insert or update) safely
    - Prevents duplicate config rows per user
    
  3. Data Safety
    - Keeps the most recently updated config for each user
    - Deletes only duplicate/older rows
    
  4. Security
    - No RLS changes needed
    - Maintains existing security policies
*/

-- Step 1: Delete duplicate rows, keeping only the most recent one per user
DELETE FROM trading_configs
WHERE id IN (
  SELECT id
  FROM (
    SELECT 
      id,
      ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC, created_at DESC) as rn
    FROM trading_configs
  ) t
  WHERE t.rn > 1
);


-- Step 2: Add unique constraint on user_id
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint 
    WHERE conname = 'trading_configs_user_id_key'
  ) THEN
    ALTER TABLE trading_configs 
      ADD CONSTRAINT trading_configs_user_id_key UNIQUE (user_id);

  END IF;

END $$;

;
