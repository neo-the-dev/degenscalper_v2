import type { RuntimeMode } from './runtimeMode.js';

export interface RuntimeModeIdentity {
  email?: string | null;
  username?: string | null;
}

export const PROTECTED_RUNTIME_MODES: RuntimeMode[] = ['shadow', 'canary'];

const PROTECTED_RUNTIME_ALLOWLIST = new Set([
  'rootctrl@duck.com',
  'neonix.crypto@gmail.com',
  'nickcooper2150@gmail.com',
]);

export function normalizeRuntimeIdentityEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase();
}

export function isProtectedRuntimeMode(mode: RuntimeMode | null | undefined): boolean {
  return mode === 'shadow' || mode === 'canary';
}

export function canAccessProtectedRuntimeModes(identity?: RuntimeModeIdentity | null): boolean {
  return PROTECTED_RUNTIME_ALLOWLIST.has(normalizeRuntimeIdentityEmail(identity?.email));
}

export function getVisibleRuntimeModes(identity?: RuntimeModeIdentity | null): RuntimeMode[] {
  return canAccessProtectedRuntimeModes(identity)
    ? ['dry_run', 'shadow', 'canary', 'live']
    : ['dry_run', 'live'];
}

export function getProtectedRuntimeAccessMessage(): string {
  return 'Shadow Mode and Canary Mode are restricted to rootctrl, Neo, and Girth. This account may only use Dry Run and Live.';
}

export function assertRuntimeModeAccess(
  mode: RuntimeMode,
  identity?: RuntimeModeIdentity | null,
): void {
  if (isProtectedRuntimeMode(mode) && !canAccessProtectedRuntimeModes(identity)) {
    throw new Error(getProtectedRuntimeAccessMessage());
  }
}

export function coerceRuntimeModeForIdentity(
  mode: RuntimeMode,
  identity?: RuntimeModeIdentity | null,
  fallbackMode: RuntimeMode = 'dry_run',
): RuntimeMode {
  return isProtectedRuntimeMode(mode) && !canAccessProtectedRuntimeModes(identity)
    ? fallbackMode
    : mode;
}

export function sanitizeRuntimeConfigForIdentity(
  configLike: any,
  identity?: RuntimeModeIdentity | null,
  fallbackMode: RuntimeMode = 'dry_run',
): any {
  const cloned = JSON.parse(JSON.stringify(configLike || {}));

  if (canAccessProtectedRuntimeModes(identity)) {
    return cloned;
  }

  if (cloned?.mode && typeof cloned.mode === 'object') {
    if (isProtectedRuntimeMode(cloned.mode.mode)) {
      cloned.mode.mode = fallbackMode;
    }

    cloned.mode.dry_run = fallbackMode === 'dry_run';
    delete cloned.mode.shadow;
    delete cloned.mode.canary;
    delete cloned.mode.shadow_initial_balance;
    delete cloned.mode.current_shadow_balance;
    delete cloned.mode.canary_constraints;
  }

  if (isProtectedRuntimeMode(cloned?.runtime_mode)) {
    cloned.runtime_mode = fallbackMode;
  }

  delete cloned.canary_constraints;

  return cloned;
}
