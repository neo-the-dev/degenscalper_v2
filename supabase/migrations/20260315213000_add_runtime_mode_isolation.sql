DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'trading_configs' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE trading_configs ADD COLUMN runtime_mode text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'bot_sessions' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE bot_sessions ADD COLUMN runtime_mode text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'bot_sessions' AND column_name = 'runtime_namespace'
  ) THEN
    ALTER TABLE bot_sessions ADD COLUMN runtime_namespace text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'bot_sessions' AND column_name = 'shadow_skip_count'
  ) THEN
    ALTER TABLE bot_sessions ADD COLUMN shadow_skip_count integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'bot_sessions' AND column_name = 'canary_rejection_count'
  ) THEN
    ALTER TABLE bot_sessions ADD COLUMN canary_rejection_count integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'positions' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE positions ADD COLUMN runtime_mode text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'trades' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE trades ADD COLUMN runtime_mode text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'bot_logs' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE bot_logs ADD COLUMN runtime_mode text;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'trading_fees' AND column_name = 'runtime_mode'
  ) THEN
    ALTER TABLE trading_fees ADD COLUMN runtime_mode text;
  END IF;
END $$;

UPDATE trading_configs
SET runtime_mode = CASE
  WHEN COALESCE((config_data -> 'mode' ->> 'mode'), '') IN ('dry_run', 'shadow', 'canary', 'live')
    THEN config_data -> 'mode' ->> 'mode'
  WHEN dry_run THEN 'dry_run'
  ELSE 'live'
END
WHERE runtime_mode IS NULL;

UPDATE bot_sessions
SET runtime_mode = CASE
  WHEN COALESCE(config_snapshot -> 'runtime_meta' ->> 'runtime_mode', '') IN ('dry_run', 'shadow', 'canary', 'live')
    THEN config_snapshot -> 'runtime_meta' ->> 'runtime_mode'
  WHEN COALESCE(config_snapshot -> 'runtime_meta' ->> 'is_dry_run', 'false') = 'true' THEN 'dry_run'
  ELSE 'live'
END
WHERE runtime_mode IS NULL;

UPDATE bot_sessions
SET runtime_namespace = user_id::text || ':' || COALESCE(runtime_mode, 'live')
WHERE runtime_namespace IS NULL;

UPDATE positions
SET runtime_mode = CASE
  WHEN is_dry_run THEN 'dry_run'
  ELSE COALESCE(
    (SELECT runtime_mode FROM trading_configs WHERE trading_configs.user_id = positions.user_id),
    'live'
  )
END
WHERE runtime_mode IS NULL;

UPDATE trades
SET runtime_mode = CASE
  WHEN is_dry_run THEN 'dry_run'
  ELSE COALESCE(
    (SELECT runtime_mode FROM trading_configs WHERE trading_configs.user_id = trades.user_id),
    'live'
  )
END
WHERE runtime_mode IS NULL;

UPDATE bot_logs
SET runtime_mode = COALESCE(
  (SELECT runtime_mode FROM trading_configs WHERE trading_configs.user_id = bot_logs.user_id),
  'dry_run'
)
WHERE runtime_mode IS NULL;

UPDATE trading_fees
SET runtime_mode = CASE
  WHEN is_dry_run THEN 'dry_run'
  ELSE COALESCE(
    (SELECT runtime_mode FROM trading_configs WHERE trading_configs.user_id = trading_fees.user_id),
    'live'
  )
END
WHERE runtime_mode IS NULL;

ALTER TABLE trading_configs ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE trading_configs ALTER COLUMN runtime_mode SET NOT NULL;
ALTER TABLE bot_sessions ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE bot_sessions ALTER COLUMN runtime_mode SET NOT NULL;
ALTER TABLE bot_sessions ALTER COLUMN runtime_namespace SET NOT NULL;
ALTER TABLE positions ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE positions ALTER COLUMN runtime_mode SET NOT NULL;
ALTER TABLE trades ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE trades ALTER COLUMN runtime_mode SET NOT NULL;
ALTER TABLE bot_logs ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE bot_logs ALTER COLUMN runtime_mode SET NOT NULL;
ALTER TABLE trading_fees ALTER COLUMN runtime_mode SET DEFAULT 'dry_run';
ALTER TABLE trading_fees ALTER COLUMN runtime_mode SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'trading_configs_runtime_mode_check'
  ) THEN
    ALTER TABLE trading_configs
      ADD CONSTRAINT trading_configs_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bot_sessions_runtime_mode_check'
  ) THEN
    ALTER TABLE bot_sessions
      ADD CONSTRAINT bot_sessions_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'positions_runtime_mode_check'
  ) THEN
    ALTER TABLE positions
      ADD CONSTRAINT positions_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'trades_runtime_mode_check'
  ) THEN
    ALTER TABLE trades
      ADD CONSTRAINT trades_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bot_logs_runtime_mode_check'
  ) THEN
    ALTER TABLE bot_logs
      ADD CONSTRAINT bot_logs_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'trading_fees_runtime_mode_check'
  ) THEN
    ALTER TABLE trading_fees
      ADD CONSTRAINT trading_fees_runtime_mode_check
      CHECK (runtime_mode IN ('dry_run', 'shadow', 'canary', 'live'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.resolve_user_runtime_mode(target_user_id uuid, dry_run_fallback boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  resolved_mode text;
BEGIN
  SELECT runtime_mode
  INTO resolved_mode
  FROM trading_configs
  WHERE user_id = target_user_id
  LIMIT 1;

  IF resolved_mode IN ('dry_run', 'shadow', 'canary', 'live') THEN
    RETURN resolved_mode;
  END IF;

  IF dry_run_fallback THEN
    RETURN 'dry_run';
  END IF;

  RETURN 'live';
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_runtime_mode_defaults()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'trading_configs' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := CASE
        WHEN COALESCE(NEW.config_data -> 'mode' ->> 'mode', '') IN ('dry_run', 'shadow', 'canary', 'live')
          THEN NEW.config_data -> 'mode' ->> 'mode'
        WHEN COALESCE(NEW.dry_run, false) THEN 'dry_run'
        ELSE 'live'
      END;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'bot_sessions' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := public.resolve_user_runtime_mode(NEW.user_id, false);
    END IF;
    IF COALESCE(NEW.runtime_namespace, '') = '' THEN
      NEW.runtime_namespace := NEW.user_id::text || ':' || NEW.runtime_mode;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'positions' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := public.resolve_user_runtime_mode(NEW.user_id, COALESCE(NEW.is_dry_run, false));
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'trades' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := public.resolve_user_runtime_mode(NEW.user_id, COALESCE(NEW.is_dry_run, false));
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'bot_logs' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := public.resolve_user_runtime_mode(NEW.user_id, false);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'trading_fees' THEN
    IF COALESCE(NEW.runtime_mode, '') NOT IN ('dry_run', 'shadow', 'canary', 'live') THEN
      NEW.runtime_mode := public.resolve_user_runtime_mode(NEW.user_id, COALESCE(NEW.is_dry_run, false));
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_trading_configs_runtime_mode_defaults ON trading_configs;
CREATE TRIGGER trg_trading_configs_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON trading_configs
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

DROP TRIGGER IF EXISTS trg_bot_sessions_runtime_mode_defaults ON bot_sessions;
CREATE TRIGGER trg_bot_sessions_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON bot_sessions
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

DROP TRIGGER IF EXISTS trg_positions_runtime_mode_defaults ON positions;
CREATE TRIGGER trg_positions_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON positions
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

DROP TRIGGER IF EXISTS trg_trades_runtime_mode_defaults ON trades;
CREATE TRIGGER trg_trades_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON trades
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

DROP TRIGGER IF EXISTS trg_bot_logs_runtime_mode_defaults ON bot_logs;
CREATE TRIGGER trg_bot_logs_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON bot_logs
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

DROP TRIGGER IF EXISTS trg_trading_fees_runtime_mode_defaults ON trading_fees;
CREATE TRIGGER trg_trading_fees_runtime_mode_defaults
BEFORE INSERT OR UPDATE ON trading_fees
FOR EACH ROW
EXECUTE FUNCTION public.apply_runtime_mode_defaults();

CREATE INDEX IF NOT EXISTS idx_trading_configs_user_runtime_mode
  ON trading_configs(user_id, runtime_mode);

CREATE INDEX IF NOT EXISTS idx_bot_sessions_user_runtime_mode_active
  ON bot_sessions(user_id, runtime_mode, is_active);

CREATE INDEX IF NOT EXISTS idx_positions_user_runtime_mode_active
  ON positions(user_id, runtime_mode, is_active);

CREATE INDEX IF NOT EXISTS idx_trades_user_runtime_mode_created
  ON trades(user_id, runtime_mode, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_logs_user_runtime_mode_created
  ON bot_logs(user_id, runtime_mode, created_at DESC);
