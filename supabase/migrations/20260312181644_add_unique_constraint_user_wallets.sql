/*
  # Add unique constraint on user_wallets.user_id

  1. Data Cleanup
    - Remove duplicate wallet rows per user, keeping only the most recently created one
    - This ensures each user has at most one wallet row

  2. Schema Changes
    - Add UNIQUE constraint on user_wallets(user_id) to prevent future duplicates

  3. Notes
    - One user had 29 duplicate wallet rows due to missing constraint
    - The most recent wallet (by created_at) is preserved for each user
*/

WITH ranked AS (
  SELECT id, user_id, 
    ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) as rn
  FROM user_wallets
)
DELETE FROM user_wallets 
WHERE id IN (
  SELECT id FROM ranked WHERE rn > 1
);


ALTER TABLE user_wallets 
ADD CONSTRAINT user_wallets_user_id_unique UNIQUE (user_id);

;
