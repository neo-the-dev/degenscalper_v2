/*
  # Add DELETE policy for trades table

  1. Security Changes
    - Add DELETE policy so users can delete their own trades
    - This is required for the reset functionality to work
*/

CREATE POLICY "Users can delete own trades"
  ON trades
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
;
