/*
  # Fix internal worker scheduler intervals

  Re-schedules the internal worker cron jobs using interval syntax that is
  supported by Supabase pg_cron for sub-minute execution.
*/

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
  '5 seconds',
  $$SELECT public.trigger_internal_worker('live-market-worker');$$
);

SELECT cron.schedule(
  'bot-trading-worker-every-15s',
  '15 seconds',
  $$SELECT public.trigger_internal_worker('trading-worker');$$
);
