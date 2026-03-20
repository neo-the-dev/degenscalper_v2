export const RUNTIME_MODES = ['dry_run', 'shadow', 'canary', 'live'] as const;

export type RuntimeMode = (typeof RUNTIME_MODES)[number];

export interface CanaryConstraints {
  allowed_assets: string[];
  allowed_market_types: string[];
  allowed_market_ids: string[];
  allowed_slugs: string[];
  max_concurrent_positions: number;
  max_total_exposure: number;
  max_trade_size: number;
  max_orders_per_minute: number | null;
}

export interface ResolvedRuntimeMode {
  kind: RuntimeMode;
  label: string;
  isDryRun: boolean;
  isShadow: boolean;
  isCanary: boolean;
  isLive: boolean;
  isSimulation: boolean;
  allowsLiveSideEffects: boolean;
  canary: CanaryConstraints | null;
  persistenceNamespace: string;
  statusKey: string;
  lockKey: string;
}

export interface CanaryTradeCandidate {
  asset: string;
  marketType: string;
  marketId: string;
  slug?: string | null;
  tradeSize: number;
  notional: number;
  activePositions: number;
  currentExposure: number;
  ordersLastMinute: number;
}

export class RuntimeModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeModeError';
  }
}

export interface SimulationBalanceKeys {
  initial: string;
  current: string;
}

export interface LiveSideEffectGuardResult {
  allowed: boolean;
  reasonCode: 'allowed' | 'simulation_blocked' | 'shadow_blocked' | 'canary_rejected';
  reasons: string[];
}

function normalizeModeCandidate(value: unknown): RuntimeMode | null {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'paper' || normalized === 'paper_trading' || normalized === 'sim' || normalized === 'simulation') {
    return 'dry_run';
  }
  if (normalized === 'dry' || normalized === 'dryrun' || normalized === 'dry_run') {
    return 'dry_run';
  }
  if (normalized === 'shadow') {
    return 'shadow';
  }
  if (normalized === 'canary') {
    return 'canary';
  }
  if (normalized === 'live' || normalized === 'production') {
    return 'live';
  }
  return null;
}

function normalizeBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function normalizeStringArray(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean);
}

function normalizeUppercaseArray(values: unknown): string[] {
  return normalizeStringArray(values).map((value) => value.toUpperCase());
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function createRuntimeNamespace(userId: string, mode: RuntimeMode): string {
  return `${userId}:${mode}`;
}

export function createRuntimeStatusKey(userId: string, mode: RuntimeMode): string {
  return `runtime-status:${userId}:${mode}`;
}

export function createRuntimeLockKey(userId: string, mode: RuntimeMode): string {
  return `run-lock:${userId}:${mode}`;
}

export function resolveRuntimeMode(configLike: any, userId = 'runtime'): ResolvedRuntimeMode {
  const modeConfig = configLike?.mode || configLike?.config_data?.mode || {};
  const topLevelDryRun = normalizeBoolean(configLike?.dry_run);
  const modeDryRun = normalizeBoolean(modeConfig?.dry_run);
  const explicitMode = normalizeModeCandidate(modeConfig?.mode ?? configLike?.runtime_mode);
  const shadowFlag = normalizeBoolean(modeConfig?.shadow) === true;
  const canaryFlag = normalizeBoolean(modeConfig?.canary) === true;

  let kind: RuntimeMode;

  if (explicitMode) {
    kind = explicitMode;
  } else if (shadowFlag) {
    kind = 'shadow';
  } else if (canaryFlag) {
    kind = 'canary';
  } else if (modeDryRun === true || topLevelDryRun === true || (modeDryRun === null && topLevelDryRun === null)) {
    kind = 'dry_run';
  } else {
    kind = 'live';
  }

  const dryRunSignal = modeDryRun ?? topLevelDryRun;
  if (kind === 'canary' && dryRunSignal === true) {
    throw new RuntimeModeError('Canary mode cannot be combined with dry_run=true.');
  }
  if (kind === 'shadow' && dryRunSignal === true) {
    throw new RuntimeModeError('Shadow mode cannot be combined with dry_run=true.');
  }
  if (kind === 'live' && dryRunSignal === true) {
    throw new RuntimeModeError('Live mode cannot be combined with dry_run=true.');
  }
  if (kind === 'dry_run' && (shadowFlag || canaryFlag)) {
    throw new RuntimeModeError('Dry-run mode cannot also be marked as shadow or canary.');
  }
  if (shadowFlag && canaryFlag) {
    throw new RuntimeModeError('Shadow mode and canary mode are mutually exclusive.');
  }

  const canary = kind === 'canary'
    ? resolveCanaryConstraints(modeConfig?.canary_constraints || configLike?.canary_constraints)
    : null;

  return {
    kind,
    label: getRuntimeModeLabel(kind),
    isDryRun: kind === 'dry_run',
    isShadow: kind === 'shadow',
    isCanary: kind === 'canary',
    isLive: kind === 'live',
    isSimulation: kind === 'dry_run' || kind === 'shadow',
    allowsLiveSideEffects: kind === 'live' || kind === 'canary',
    canary,
    persistenceNamespace: createRuntimeNamespace(userId, kind),
    statusKey: createRuntimeStatusKey(userId, kind),
    lockKey: createRuntimeLockKey(userId, kind),
  };
}

export function resolveCanaryConstraints(value: any): CanaryConstraints {
  const constraints: CanaryConstraints = {
    allowed_assets: unique(normalizeUppercaseArray(value?.allowed_assets ?? value?.allowed_symbols)),
    allowed_market_types: unique(normalizeUppercaseArray(value?.allowed_market_types ?? value?.allowed_timeframes)),
    allowed_market_ids: unique(normalizeStringArray(value?.allowed_market_ids ?? value?.allowed_markets)),
    allowed_slugs: unique(normalizeStringArray(value?.allowed_slugs)),
    max_concurrent_positions: Number(value?.max_concurrent_positions),
    max_total_exposure: Number(value?.max_total_exposure ?? value?.max_notional),
    max_trade_size: Number(value?.max_trade_size),
    max_orders_per_minute: value?.max_orders_per_minute === undefined || value?.max_orders_per_minute === null
      ? null
      : Number(value?.max_orders_per_minute),
  };

  if (
    constraints.allowed_assets.length === 0
    && constraints.allowed_market_types.length === 0
    && constraints.allowed_market_ids.length === 0
    && constraints.allowed_slugs.length === 0
  ) {
    throw new RuntimeModeError('Canary mode requires an explicit asset, market, slug, or timeframe allowlist.');
  }

  if (!Number.isFinite(constraints.max_concurrent_positions) || constraints.max_concurrent_positions < 1) {
    throw new RuntimeModeError('Canary mode requires max_concurrent_positions >= 1.');
  }

  if (!Number.isFinite(constraints.max_total_exposure) || constraints.max_total_exposure <= 0) {
    throw new RuntimeModeError('Canary mode requires max_total_exposure > 0.');
  }

  if (!Number.isFinite(constraints.max_trade_size) || constraints.max_trade_size <= 0) {
    throw new RuntimeModeError('Canary mode requires max_trade_size > 0.');
  }

  if (
    constraints.max_orders_per_minute !== null
    && (!Number.isFinite(constraints.max_orders_per_minute) || constraints.max_orders_per_minute < 1)
  ) {
    throw new RuntimeModeError('Canary mode max_orders_per_minute must be >= 1 when provided.');
  }

  return constraints;
}

export function getRuntimeModeLabel(mode: RuntimeMode): string {
  switch (mode) {
    case 'dry_run':
      return 'Dry Run';
    case 'shadow':
      return 'Shadow';
    case 'canary':
      return 'Canary';
    case 'live':
      return 'Live';
    default:
      return 'Unknown';
  }
}

export function buildModeConfigPatch(mode: RuntimeMode, existingMode: any = {}): any {
  return {
    ...existingMode,
    mode,
    dry_run: mode === 'dry_run',
    shadow: mode === 'shadow',
    canary: mode === 'canary',
  };
}

export function normalizeRuntimeModeConfig(configLike: any, modeOverride?: RuntimeMode | null): any {
  const base = { ...(configLike || {}) };
  const nestedConfig = base.config_data ? { ...(base.config_data || {}) } : null;
  const existingMode = {
    ...(nestedConfig?.mode || {}),
    ...(base.mode || {}),
  };
  const resolvedMode = modeOverride
    || normalizeModeCandidate(existingMode.mode)
    || normalizeModeCandidate(base.runtime_mode)
    || null;

  if (!resolvedMode) {
    return base;
  }

  const patchedMode = buildModeConfigPatch(resolvedMode, existingMode);

  if (nestedConfig) {
    nestedConfig.mode = patchedMode;
    base.config_data = nestedConfig;
  }

  base.mode = patchedMode;
  base.dry_run = resolvedMode === 'dry_run';
  base.runtime_mode = resolvedMode;

  return base;
}

export function getSimulationBalanceKeys(mode: RuntimeMode): SimulationBalanceKeys {
  switch (mode) {
    case 'shadow':
      return {
        initial: 'shadow_initial_balance',
        current: 'current_shadow_balance',
      };
    case 'dry_run':
    default:
      return {
        initial: 'dry_run_initial_balance',
        current: 'current_dry_balance',
      };
  }
}

export function evaluateCanaryCandidate(
  resolvedMode: ResolvedRuntimeMode,
  candidate: CanaryTradeCandidate,
): string[] {
  if (!resolvedMode.isCanary || !resolvedMode.canary) {
    return [];
  }

  const reasons: string[] = [];
  const constraints = resolvedMode.canary;
  const normalizedAsset = String(candidate.asset || '').toUpperCase();
  const normalizedMarketType = String(candidate.marketType || '').toUpperCase();
  const normalizedMarketId = String(candidate.marketId || '').trim();
  const normalizedSlug = String(candidate.slug || '').trim();

  if (constraints.allowed_assets.length > 0 && !constraints.allowed_assets.includes(normalizedAsset)) {
    reasons.push(`asset ${normalizedAsset} is outside the canary allowlist`);
  }
  if (constraints.allowed_market_types.length > 0 && !constraints.allowed_market_types.includes(normalizedMarketType)) {
    reasons.push(`market type ${normalizedMarketType} is outside the canary allowlist`);
  }
  if (constraints.allowed_market_ids.length > 0 && !constraints.allowed_market_ids.includes(normalizedMarketId)) {
    reasons.push(`market ${normalizedMarketId} is outside the canary allowlist`);
  }
  if (constraints.allowed_slugs.length > 0 && !constraints.allowed_slugs.includes(normalizedSlug)) {
    reasons.push(`slug ${normalizedSlug || 'unknown'} is outside the canary allowlist`);
  }
  if (candidate.activePositions >= constraints.max_concurrent_positions) {
    reasons.push(`max concurrent positions reached (${candidate.activePositions}/${constraints.max_concurrent_positions})`);
  }
  if (candidate.tradeSize > constraints.max_trade_size) {
    reasons.push(`trade size ${candidate.tradeSize} exceeds cap ${constraints.max_trade_size}`);
  }
  if ((candidate.currentExposure + candidate.notional) > constraints.max_total_exposure) {
    reasons.push(`total exposure ${(candidate.currentExposure + candidate.notional).toFixed(2)} exceeds cap ${constraints.max_total_exposure.toFixed(2)}`);
  }
  if (
    constraints.max_orders_per_minute !== null
    && candidate.ordersLastMinute >= constraints.max_orders_per_minute
  ) {
    reasons.push(`orders per minute reached (${candidate.ordersLastMinute}/${constraints.max_orders_per_minute})`);
  }

  return reasons;
}

export function evaluateLiveSideEffectGuard(
  resolvedMode: ResolvedRuntimeMode,
  candidate?: CanaryTradeCandidate | null,
): LiveSideEffectGuardResult {
  if (resolvedMode.isDryRun) {
    return {
      allowed: false,
      reasonCode: 'simulation_blocked',
      reasons: ['dry_run never executes live side effects'],
    };
  }

  if (resolvedMode.isShadow) {
    return {
      allowed: false,
      reasonCode: 'shadow_blocked',
      reasons: ['shadow mode blocks all live order, cancel, modify, and claim side effects'],
    };
  }

  if (resolvedMode.isCanary) {
    const reasons = candidate ? evaluateCanaryCandidate(resolvedMode, candidate) : [];
    if (reasons.length > 0) {
      return {
        allowed: false,
        reasonCode: 'canary_rejected',
        reasons,
      };
    }
  }

  return {
    allowed: true,
    reasonCode: 'allowed',
    reasons: [],
  };
}
