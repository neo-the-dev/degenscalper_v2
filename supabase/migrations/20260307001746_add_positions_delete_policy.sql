/*
  # Add DELETE policy for positions table

  1. Security Changes
    - Add DELETE policy so users can delete their own positions
    - This is required for the reset functionality to work
*/

CREATE POLICY "Users can delete own positions"
  ON positions
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
;
