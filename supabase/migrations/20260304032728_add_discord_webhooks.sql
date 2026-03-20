/*
  # Add Discord Webhook Support

  1. New Tables
    - `discord_webhooks`
      - `id` (uuid, primary key)
      - `user_id` (uuid, foreign key to auth.users)
      - `webhook_url` (text, encrypted webhook URL)
      - `is_enabled` (boolean, toggle for webhook notifications)
      - `created_at` (timestamptz)
      - `updated_at` (timestamptz)

  2. Security
    - Enable RLS on `discord_webhooks` table
    - Add policies for users to manage their own webhooks
*/

CREATE TABLE IF NOT EXISTS discord_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  webhook_url text NOT NULL,
  is_enabled boolean DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  UNIQUE(user_id)
);


ALTER TABLE discord_webhooks ENABLE ROW LEVEL SECURITY;


CREATE POLICY "Users can view own webhook"
  ON discord_webhooks FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);


CREATE POLICY "Users can insert own webhook"
  ON discord_webhooks FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can update own webhook"
  ON discord_webhooks FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);


CREATE POLICY "Users can delete own webhook"
  ON discord_webhooks FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);


-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_discord_webhooks_user_id ON discord_webhooks(user_id);


-- Add updated_at trigger
CREATE OR REPLACE FUNCTION update_discord_webhooks_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();

  RETURN NEW;

END;

$$ LANGUAGE plpgsql;


CREATE TRIGGER discord_webhooks_updated_at
  BEFORE UPDATE ON discord_webhooks
  FOR EACH ROW
  EXECUTE FUNCTION update_discord_webhooks_updated_at();

;
