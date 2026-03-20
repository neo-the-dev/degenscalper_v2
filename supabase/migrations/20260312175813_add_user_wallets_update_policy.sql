/*
  # Add UPDATE policy for user_wallets table

  1. Security Changes
    - Add UPDATE policy so authenticated users can update their own wallet row
    - This fixes the "Save Wallet" flow where an existing wallet needs to be updated

  2. Notes
    - The table already has SELECT and INSERT policies
    - Without this UPDATE policy, users cannot update their wallet after initial creation
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'user_wallets' 
    AND policyname = 'Users can update own wallets'
  ) THEN
    CREATE POLICY "Users can update own wallets"
      ON user_wallets
      FOR UPDATE
      TO authenticated
      USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid());

  END IF;

END $$;

;
