/*
  # Add Hourly Report Webhook Settings

  ## Overview
  This migration adds support for optional hourly trading reports via Discord webhook.

  ## New Columns on `discord_webhooks`
  - `hourly_report_enabled` (boolean) - Whether to send hourly reports
  - `last_hourly_report_at` (timestamptz) - Timestamp of last hourly report sent
  - `hourly_report_data` (jsonb) - Tracking data for hourly report calculations

  ## How Hourly Reports Work
  - Every hour (when bot is running), sends a summary to Discord
  - Contains: Start balance, trades count, win rate, realized/unrealized/total PnL, trading mode
  - Only sent if hourly_report_enabled is true
*/

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'discord_webhooks' AND column_name = 'hourly_report_enabled'
  ) THEN
    ALTER TABLE discord_webhooks ADD COLUMN hourly_report_enabled boolean DEFAULT false;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'discord_webhooks' AND column_name = 'last_hourly_report_at'
  ) THEN
    ALTER TABLE discord_webhooks ADD COLUMN last_hourly_report_at timestamptz DEFAULT NULL;

  END IF;

END $$;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'discord_webhooks' AND column_name = 'hourly_report_data'
  ) THEN
    ALTER TABLE discord_webhooks ADD COLUMN hourly_report_data jsonb DEFAULT NULL;

  END IF;

END $$;

;
