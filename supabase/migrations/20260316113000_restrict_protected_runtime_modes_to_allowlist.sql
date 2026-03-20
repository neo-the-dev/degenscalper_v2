CREATE OR REPLACE FUNCTION public.is_privileged_runtime_user(target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = target_user_id
      AND lower(email) IN (
        'rootctrl@duck.com',
        'neonix.crypto@gmail.com',
        'nickcooper2150@gmail.com'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.extract_requested_runtime_mode(
  config_payload jsonb,
  requested_runtime_mode text,
  dry_run_fallback boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  normalized_runtime_mode text := lower(coalesce(requested_runtime_mode, ''));
  config_mode text := lower(coalesce(config_payload -> 'mode' ->> 'mode', ''));
  shadow_flag boolean := coalesce((config_payload -> 'mode' ->> 'shadow')::boolean, false);
  canary_flag boolean := coalesce((config_payload -> 'mode' ->> 'canary')::boolean, false);
  dry_flag boolean := coalesce((config_payload -> 'mode' ->> 'dry_run')::boolean, dry_run_fallback);
BEGIN
  IF normalized_runtime_mode IN ('dry_run', 'shadow', 'canary', 'live') THEN
    RETURN normalized_runtime_mode;
  END IF;

  IF config_mode IN ('dry_run', 'shadow', 'canary', 'live') THEN
    RETURN config_mode;
  END IF;

  IF shadow_flag THEN
    RETURN 'shadow';
  END IF;

  IF canary_flag THEN
    RETURN 'canary';
  END IF;

  IF dry_flag THEN
    RETURN 'dry_run';
  END IF;

  RETURN 'live';
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_protected_runtime_mode_allowlist()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  requested_mode text;
BEGIN
  IF TG_TABLE_NAME = 'trading_configs' THEN
    requested_mode := public.extract_requested_runtime_mode(
      coalesce(NEW.config_data, '{}'::jsonb),
      NEW.runtime_mode,
      coalesce(NEW.dry_run, false)
    );
  ELSIF TG_TABLE_NAME = 'bot_sessions' THEN
    requested_mode := lower(coalesce(
      NEW.runtime_mode,
      NEW.config_snapshot -> 'runtime_meta' ->> 'runtime_mode',
      ''
    ));
  ELSE
    RETURN NEW;
  END IF;

  IF requested_mode IN ('shadow', 'canary') AND NOT public.is_privileged_runtime_user(NEW.user_id) THEN
    RAISE EXCEPTION 'Shadow Mode and Canary Mode are restricted to rootctrl, Neo, and Girth. This account may only use Dry Run and Live.';
  END IF;

  RETURN NEW;
END;
$$;

UPDATE public.trading_configs
SET dry_run = true,
    runtime_mode = 'dry_run',
    config_data = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(coalesce(config_data, '{}'::jsonb), '{mode,mode}', '"dry_run"'::jsonb, true),
          '{mode,dry_run}', 'true'::jsonb, true
        ),
        '{mode,shadow}', 'false'::jsonb, true
      ),
      '{mode,canary}', 'false'::jsonb, true
    )
WHERE NOT public.is_privileged_runtime_user(user_id)
  AND public.extract_requested_runtime_mode(
    coalesce(config_data, '{}'::jsonb),
    runtime_mode,
    coalesce(dry_run, false)
  ) IN ('shadow', 'canary');

UPDATE public.bot_sessions
SET is_active = false,
    stopped_at = coalesce(stopped_at, now())
WHERE is_active = true
  AND NOT public.is_privileged_runtime_user(user_id)
  AND lower(coalesce(runtime_mode, config_snapshot -> 'runtime_meta' ->> 'runtime_mode', '')) IN ('shadow', 'canary');

DROP TRIGGER IF EXISTS trg_trading_configs_protected_runtime_allowlist ON public.trading_configs;
CREATE TRIGGER trg_trading_configs_protected_runtime_allowlist
BEFORE INSERT OR UPDATE ON public.trading_configs
FOR EACH ROW
EXECUTE FUNCTION public.enforce_protected_runtime_mode_allowlist();

DROP TRIGGER IF EXISTS trg_bot_sessions_protected_runtime_allowlist ON public.bot_sessions;
CREATE TRIGGER trg_bot_sessions_protected_runtime_allowlist
BEFORE INSERT OR UPDATE ON public.bot_sessions
FOR EACH ROW
EXECUTE FUNCTION public.enforce_protected_runtime_mode_allowlist();
