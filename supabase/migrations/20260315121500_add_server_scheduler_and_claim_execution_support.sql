/*
  # Server Scheduler + Claim Execution Support

  1. Adds internal runtime settings storage for scheduler secrets.
  2. Schedules server-side worker execution via pg_cron + pg_net.
  3. Expands claim tracking tables for server-side/manual claim execution.
*/

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.internal_runtime_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.internal_runtime_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'internal_runtime_settings'
      AND policyname = 'No direct access to internal runtime settings'
  ) THEN
    CREATE POLICY "No direct access to internal runtime settings"
      ON public.internal_runtime_settings
      FOR ALL
      TO authenticated
      USING (false)
      WITH CHECK (false);
  END IF;
END $$;

INSERT INTO public.internal_runtime_settings (key, value)
VALUES (
  'bot_scheduler_token',
  md5(random()::text || clock_timestamp()::text || txid_current()::text) ||
  md5(random()::text || statement_timestamp()::text || txid_current()::text)
)
ON CONFLICT (key) DO NOTHING;

DROP TRIGGER IF EXISTS update_internal_runtime_settings_updated_at ON public.internal_runtime_settings;
CREATE TRIGGER update_internal_runtime_settings_updated_at
  BEFORE UPDATE ON public.internal_runtime_settings
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.auto_claim_settings
  ADD COLUMN IF NOT EXISTS last_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

ALTER TABLE public.winnings_claims
  ADD COLUMN IF NOT EXISTS condition_id text,
  ADD COLUMN IF NOT EXISTS fee_amount numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'claimed',
  ADD COLUMN IF NOT EXISTS error_message text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'winnings_claims_status_check'
  ) THEN
    ALTER TABLE public.winnings_claims
      ADD CONSTRAINT winnings_claims_status_check
      CHECK (status IN ('pending', 'claimed', 'failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_winnings_claims_condition_id
  ON public.winnings_claims(condition_id);

CREATE OR REPLACE FUNCTION public.trigger_internal_worker(worker_name text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  scheduler_token text;
  request_id bigint;
  function_url text := 'https://ngnuxbfgsproawcjmnop.supabase.co/functions/v1/';
BEGIN
  SELECT value
  INTO scheduler_token
  FROM public.internal_runtime_settings
  WHERE key = 'bot_scheduler_token';

  IF scheduler_token IS NULL OR scheduler_token = '' THEN
    RAISE EXCEPTION 'bot_scheduler_token is missing';
  END IF;

  SELECT net.http_post(
    url := function_url || worker_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Bot-Scheduler-Token', scheduler_token
    ),
    body := '{}'::jsonb
  )
  INTO request_id;

  RETURN request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_internal_worker(text) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  live_job_id bigint;
  trading_job_id bigint;
BEGIN
  SELECT jobid INTO live_job_id
  FROM cron.job
  WHERE jobname = 'bot-live-market-worker-every-5s';

  IF live_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(live_job_id);
  END IF;

  SELECT jobid INTO trading_job_id
  FROM cron.job
  WHERE jobname = 'bot-trading-worker-every-15s';

  IF trading_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(trading_job_id);
  END IF;
END $$;

SELECT cron.schedule(
  'bot-live-market-worker-every-5s',
  '*/5 * * * * *',
  $$SELECT public.trigger_internal_worker('live-market-worker');$$
)
WHERE NOT EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'bot-live-market-worker-every-5s'
);

SELECT cron.schedule(
  'bot-trading-worker-every-15s',
  '*/15 * * * * *',
  $$SELECT public.trigger_internal_worker('trading-worker');$$
)
WHERE NOT EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'bot-trading-worker-every-15s'
);
