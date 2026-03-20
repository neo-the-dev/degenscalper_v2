import assert from 'node:assert/strict';
import {
  createRuntimeLockKey,
  createRuntimeNamespace,
  createRuntimeStatusKey,
  evaluateLiveSideEffectGuard,
  normalizeRuntimeModeConfig,
  resolveRuntimeMode,
} from '../.codex-test-dist/src/utils/runtimeMode.js';
import {
  assertRuntimeModeAccess,
  canAccessProtectedRuntimeModes,
  coerceRuntimeModeForIdentity,
  getVisibleRuntimeModes,
  sanitizeRuntimeConfigForIdentity,
} from '../.codex-test-dist/src/utils/runtimeModeAccess.js';
import {
  getLegacyPolymarketProxyWarning,
  stripLegacyPolymarketProxyFields,
} from '../.codex-test-dist/src/utils/managedPolymarketGateway.js';

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

runTest('invalid runtime combinations fail fast', () => {
  assert.throws(
    () => resolveRuntimeMode({ mode: { mode: 'shadow', dry_run: true } }, 'user-1'),
    /Shadow mode cannot be combined with dry_run=true/,
  );
  assert.throws(
    () => resolveRuntimeMode({ mode: { mode: 'canary', dry_run: true } }, 'user-1'),
    /Canary mode cannot be combined with dry_run=true/,
  );
  assert.throws(
    () => resolveRuntimeMode({ mode: { dry_run: false, shadow: true, canary: true } }, 'user-1'),
    /Shadow mode and canary mode are mutually exclusive/,
  );
});

runTest('runtime identity helpers stay isolated by mode', () => {
  assert.equal(createRuntimeNamespace('user-1', 'dry_run'), 'user-1:dry_run');
  assert.equal(createRuntimeNamespace('user-1', 'shadow'), 'user-1:shadow');
  assert.equal(createRuntimeStatusKey('user-1', 'canary'), 'runtime-status:user-1:canary');
  assert.equal(createRuntimeLockKey('user-1', 'live'), 'run-lock:user-1:live');
});

runTest('normalization repairs stale legacy dry_run flags before resolution', () => {
  const normalized = normalizeRuntimeModeConfig({
    dry_run: true,
    runtime_mode: 'shadow',
    mode: {
      mode: 'shadow',
      dry_run: true,
      shadow: false,
      canary: false,
    },
  });

  const resolved = resolveRuntimeMode(normalized, 'user-1');
  assert.equal(resolved.kind, 'shadow');
  assert.equal(normalized.dry_run, false);
  assert.equal(normalized.mode.dry_run, false);
  assert.equal(normalized.mode.shadow, true);
});

runTest('shadow mode blocks live side effects', () => {
  const shadowMode = resolveRuntimeMode({
    mode: {
      mode: 'shadow',
      dry_run: false,
      shadow: true,
      shadow_initial_balance: 1000,
      current_shadow_balance: 1000,
    },
  }, 'user-1');

  const guard = evaluateLiveSideEffectGuard(shadowMode, {
    asset: 'BTC',
    marketType: '15m',
    marketId: 'market-1',
    tradeSize: 5,
    notional: 25,
    activePositions: 0,
    currentExposure: 0,
    ordersLastMinute: 0,
  });

  assert.equal(guard.allowed, false);
  assert.equal(guard.reasonCode, 'shadow_blocked');
  assert.match(guard.reasons.join(' '), /blocks all live order/i);
});

runTest('canary guard rejects out-of-scope trades and allows in-scope trades', () => {
  const canaryMode = resolveRuntimeMode({
    mode: {
      mode: 'canary',
      dry_run: false,
      canary: true,
      canary_constraints: {
        allowed_assets: ['BTC'],
        allowed_market_types: ['15M'],
        allowed_market_ids: [],
        allowed_slugs: [],
        max_concurrent_positions: 1,
        max_total_exposure: 25,
        max_trade_size: 5,
        max_orders_per_minute: 2,
      },
    },
  }, 'user-1');

  const rejected = evaluateLiveSideEffectGuard(canaryMode, {
    asset: 'ETH',
    marketType: '1h',
    marketId: 'market-2',
    tradeSize: 10,
    notional: 50,
    activePositions: 1,
    currentExposure: 20,
    ordersLastMinute: 2,
  });

  assert.equal(rejected.allowed, false);
  assert.equal(rejected.reasonCode, 'canary_rejected');
  assert.ok(rejected.reasons.length >= 3);

  const allowed = evaluateLiveSideEffectGuard(canaryMode, {
    asset: 'BTC',
    marketType: '15m',
    marketId: 'market-1',
    tradeSize: 5,
    notional: 20,
    activePositions: 0,
    currentExposure: 0,
    ordersLastMinute: 0,
  });

  assert.equal(allowed.allowed, true);
  assert.equal(allowed.reasonCode, 'allowed');
});

runTest('unsafe canary configs fail closed at startup validation', () => {
  assert.throws(
    () => resolveRuntimeMode({ mode: { mode: 'canary', dry_run: false, canary: true } }, 'user-1'),
    /requires an explicit asset, market, slug, or timeframe allowlist/,
  );
  assert.throws(
    () => resolveRuntimeMode({
      mode: {
        mode: 'canary',
        dry_run: false,
        canary: true,
        canary_constraints: {
          allowed_assets: ['BTC'],
          max_concurrent_positions: 0,
          max_total_exposure: 25,
          max_trade_size: 5,
        },
      },
    }, 'user-1'),
    /max_concurrent_positions >= 1/,
  );
  assert.throws(
    () => resolveRuntimeMode({
      mode: {
        mode: 'canary',
        dry_run: false,
        canary: true,
        canary_constraints: {
          allowed_assets: ['BTC'],
          max_concurrent_positions: 1,
          max_total_exposure: 25,
          max_trade_size: 5,
          max_orders_per_minute: 0,
        },
      },
    }, 'user-1'),
    /max_orders_per_minute must be >= 1/,
  );
});

runTest('protected runtimes are restricted to the allowlisted operator emails', () => {
  assert.equal(canAccessProtectedRuntimeModes({ email: 'rootctrl@duck.com' }), true);
  assert.equal(canAccessProtectedRuntimeModes({ email: 'ROOTCTRL@DUCK.COM ' }), true);
  assert.equal(canAccessProtectedRuntimeModes({ email: 'someone@example.com' }), false);
  assert.deepEqual(getVisibleRuntimeModes({ email: 'someone@example.com' }), ['dry_run', 'live']);
  assert.deepEqual(getVisibleRuntimeModes({ email: 'nickcooper2150@gmail.com' }), ['dry_run', 'shadow', 'canary', 'live']);
});

runTest('protected runtime coercion and access assertions fail closed for non-allowlisted users', () => {
  assert.equal(
    coerceRuntimeModeForIdentity('shadow', { email: 'someone@example.com' }),
    'dry_run',
  );
  assert.equal(
    coerceRuntimeModeForIdentity('canary', { email: 'someone@example.com' }, 'live'),
    'live',
  );
  assert.equal(
    coerceRuntimeModeForIdentity('shadow', { email: 'neonix.crypto@gmail.com' }),
    'shadow',
  );
  assert.throws(
    () => assertRuntimeModeAccess('canary', { email: 'someone@example.com' }),
    /restricted to rootctrl, Neo, and Girth/i,
  );
});

runTest('protected runtime config details are stripped for non-allowlisted users', () => {
  const sanitized = sanitizeRuntimeConfigForIdentity({
    mode: {
      mode: 'shadow',
      dry_run: false,
      shadow: true,
      canary: false,
      shadow_initial_balance: 1000,
      current_shadow_balance: 1000,
      canary_constraints: {
        allowed_assets: ['BTC'],
      },
    },
    runtime_mode: 'shadow',
  }, { email: 'someone@example.com' }, 'dry_run');

  assert.equal(sanitized.mode.mode, 'dry_run');
  assert.equal(sanitized.mode.dry_run, true);
  assert.equal('shadow' in sanitized.mode, false);
  assert.equal('canary' in sanitized.mode, false);
  assert.equal('shadow_initial_balance' in sanitized.mode, false);
  assert.equal('canary_constraints' in sanitized.mode, false);
  assert.equal(sanitized.runtime_mode, 'dry_run');
});

runTest('legacy per-user proxy fields are stripped for managed gateway hosting', () => {
  const result = stripLegacyPolymarketProxyFields({
    execution: {
      trade_size: 10,
      clob_proxy_url: 'https://old.example.com',
      gamma_proxy_url: 'https://old.example.com/gamma-api',
      data_proxy_url: 'https://old.example.com/data-api',
      polymarket_proxy_url: 'https://legacy.example.com',
    },
  });

  assert.deepEqual(result.removedFields, [
    'clob_proxy_url',
    'gamma_proxy_url',
    'data_proxy_url',
    'polymarket_proxy_url',
  ]);
  assert.equal(result.config.execution.trade_size, 10);
  assert.equal('clob_proxy_url' in result.config.execution, false);
  assert.match(
    getLegacyPolymarketProxyWarning(result.removedFields),
    /operator-managed shared gateway/i,
  );
});

console.log('All runtime mode tests passed.');
