/*
  # Send scheduler token via query param for internal worker calls

  Supabase edge gateway preserves query params for these internal requests more
  reliably than request bodies/custom headers when no user bearer token is
  present. The workers still keep the body/header copy as a fallback.
*/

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
    url := function_url || worker_name || '?scheduler_token=' || scheduler_token,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Bot-Scheduler-Token', scheduler_token,
      'apikey', anon_key
    ),
    body := jsonb_build_object('scheduler_token', scheduler_token)
  )
  INTO request_id;

  RETURN request_id;
END;
$$;
