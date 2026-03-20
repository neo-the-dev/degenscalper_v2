/*
  # Reschedule live market worker every second

  Removes the legacy 5-second live market refresh cadence and replaces it with
  a 1-second server-side scheduler so the dashboard can subscribe to pushed
  updates instead of triggering user-scoped refreshes from the browser.
*/

DO $$
DECLARE
  live_job_id bigint;
BEGIN
  FOR live_job_id IN
    SELECT jobid
    FROM cron.job
    WHERE jobname IN (
      'bot-live-market-worker-every-5s',
      'bot-live-market-worker-every-1s'
    )
  LOOP
    PERFORM cron.unschedule(live_job_id);
  END LOOP;
END $$;

SELECT cron.schedule(
  'bot-live-market-worker-every-1s',
  '1 second',
  $$SELECT public.trigger_internal_worker('live-market-worker');$$
);
