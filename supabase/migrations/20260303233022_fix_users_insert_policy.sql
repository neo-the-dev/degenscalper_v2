/*
  # Fix Users Table RLS Policy

  1. Changes
    - Add INSERT policy to allow new users to create their profile during signup
    
  2. Security
    - Policy ensures users can only insert their own record (matching auth.uid())
*/

-- Add INSERT policy for users table
CREATE POLICY "Users can insert own profile"
  ON users FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

;
