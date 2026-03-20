/*
  # Add Bot Logs Table

  1. New Tables
    - `bot_logs`
      - `id` (uuid, primary key)
      - `user_id` (uuid, references users)
      - `message` (text)
      - `log_type` (text) - info, error, success, warning, trade
      - `metadata` (jsonb) - additional structured data
      - `created_at` (timestamptz)
      
  2. Security
    - Enable RLS on `bot_logs` table
    - Add policy for users to read their own logs
    - Add policy for users to insert their own logs
    
  3. Indexes
    - Index on user_id for fast lookups
    - Index on created_at for chronological sorting
*/

CREATE TABLE IF NOT EXISTS bot_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE NOT NULL,
  message text NOT NULL,
  log_type text NOT NULL DEFAULT 'info',
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);


ALTER TABLE bot_logs ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can read own logs"
  ON bot_logs FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own logs"
  ON bot_logs FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE INDEX IF NOT EXISTS bot_logs_user_id_idx ON bot_logs(user_id);

CREATE INDEX IF NOT EXISTS bot_logs_created_at_idx ON bot_logs(created_at DESC);

;
