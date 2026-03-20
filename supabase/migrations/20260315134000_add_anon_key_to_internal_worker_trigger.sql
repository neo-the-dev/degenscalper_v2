/*
  # Add anon key header to internal worker trigger

  Supabase edge invocations require an `apikey` header even when JWT verification
  is disabled. Store the public anon key for internal worker calls and include it
  in the pg_net trigger function.
*/

INSERT INTO public.internal_runtime_settings (key, value)
VALUES (
  'supabase_function_anon_key',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5nbnV4YmZnc3Byb2F3Y2ptbm9wIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI1NDk4NDMsImV4cCI6MjA4ODEyNTg0M30.VnbhYBhZ931RJC6Iea7cq9pj6kcKawqKgcL_gpDd4F4'
)
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value;

CREATE OR REPLACE FUNCTION public.trigger_internal_worker(worker_name text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  scheduler_token text;
  anon_key text;
  request_id bigint;
  function_url text := 'https://ngnuxbfgsproawcjmnop.supabase.co/functions/v1/';
BEGIN
  SELECT value
  INTO scheduler_token
  FROM public.internal_runtime_settings
  WHERE key = 'bot_scheduler_token';

  SELECT value
  INTO anon_key
  FROM public.internal_runtime_settings
  WHERE key = 'supabase_function_anon_key';

  IF scheduler_token IS NULL OR scheduler_token = '' THEN
    RAISE EXCEPTION 'bot_scheduler_token is missing';
  END IF;

  IF anon_key IS NULL OR anon_key = '' THEN
    RAISE EXCEPTION 'supabase_function_anon_key is missing';
  END IF;

  SELECT net.http_post(
    url := function_url || worker_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Bot-Scheduler-Token', scheduler_token,
      'apikey', anon_key
    ),
    body := '{}'::jsonb
  )
  INTO request_id;

  RETURN request_id;
END;
$$;
