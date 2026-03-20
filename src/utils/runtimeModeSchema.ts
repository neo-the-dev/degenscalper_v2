import { supabase } from '../lib/supabase';

const RUNTIME_MODE_MIGRATION_FILE = 'supabase/migrations/20260315213000_add_runtime_mode_isolation.sql';
const CACHE_TTL_MS = 30_000;

type RuntimeSchemaProbe = {
  table: string;
  select: string;
  detail: string;
};

export interface RuntimeModeSchemaStatus {
  supported: boolean;
  checkedAt: number;
  detail: string | null;
}

const PROBES: RuntimeSchemaProbe[] = [
  {
    table: 'trading_configs',
    select: 'id, runtime_mode',
    detail: 'trading_configs.runtime_mode',
  },
  {
    table: 'bot_sessions',
    select: 'id, runtime_mode, runtime_namespace, shadow_skip_count, canary_rejection_count',
    detail: 'bot_sessions runtime isolation columns',
  },
  {
    table: 'positions',
    select: 'id, runtime_mode',
    detail: 'positions.runtime_mode',
  },
  {
    table: 'trades',
    select: 'id, runtime_mode',
    detail: 'trades.runtime_mode',
  },
  {
    table: 'bot_logs',
    select: 'id, runtime_mode',
    detail: 'bot_logs.runtime_mode',
  },
];

let cachedStatus: RuntimeModeSchemaStatus | null = null;
let cachedPromise: Promise<RuntimeModeSchemaStatus> | null = null;

export function isRuntimeModeSchemaError(error: any): boolean {
  const combined = [
    error?.message,
    error?.details,
    error?.hint,
    error?.error_description,
  ]
    .filter(Boolean)
    .join(' ');

  return /Could not find the '.*' column/i.test(combined)
    || /schema cache/i.test(combined)
    || /PGRST/i.test(combined);
}

export function getRuntimeModeSchemaFailureMessage(detail?: string | null): string {
  const scope = detail ? `${detail} is missing from the hosted schema cache.` : 'The runtime-mode schema rollout is incomplete.';
  return `${scope} Apply ${RUNTIME_MODE_MIGRATION_FILE} to your Supabase project, then refresh the PostgREST schema cache or wait for Supabase to refresh it. Shadow and canary runtime isolation stay blocked until that rollout is complete.`;
}

export async function getRuntimeModeSchemaStatus(forceRefresh = false): Promise<RuntimeModeSchemaStatus> {
  const now = Date.now();

  if (!forceRefresh && cachedStatus && (now - cachedStatus.checkedAt) < CACHE_TTL_MS) {
    return cachedStatus;
  }

  if (!forceRefresh && cachedPromise) {
    return cachedPromise;
  }

  cachedPromise = (async () => {
    for (const probe of PROBES) {
      const { error } = await supabase
        .from(probe.table)
        .select(probe.select)
        .limit(1);

      if (error && isRuntimeModeSchemaError(error)) {
        cachedStatus = {
          supported: false,
          checkedAt: Date.now(),
          detail: probe.detail,
        };
        cachedPromise = null;
        return cachedStatus;
      }
    }

    cachedStatus = {
      supported: true,
      checkedAt: Date.now(),
      detail: null,
    };
    cachedPromise = null;
    return cachedStatus;
  })();

  return cachedPromise;
}
