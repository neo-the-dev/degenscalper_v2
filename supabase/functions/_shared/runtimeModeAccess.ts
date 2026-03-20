import type { RuntimeMode } from "./runtimeMode.ts";

export interface RuntimeModeIdentity {
  email?: string | null;
  username?: string | null;
}

const PROTECTED_RUNTIME_ALLOWLIST = new Set([
  "rootctrl@duck.com",
  "neonix.crypto@gmail.com",
  "nickcooper2150@gmail.com",
]);

export function normalizeRuntimeIdentityEmail(email: unknown): string {
  return String(email || "").trim().toLowerCase();
}

export function isProtectedRuntimeMode(mode: RuntimeMode | null | undefined): boolean {
  return mode === "shadow" || mode === "canary";
}

export function canAccessProtectedRuntimeModes(identity?: RuntimeModeIdentity | null): boolean {
  return PROTECTED_RUNTIME_ALLOWLIST.has(normalizeRuntimeIdentityEmail(identity?.email));
}

export function getProtectedRuntimeAccessMessage(): string {
  return "Shadow Mode and Canary Mode are restricted to rootctrl, Neo, and Girth. This account may only use Dry Run and Live.";
}

export function assertRuntimeModeAccess(
  mode: RuntimeMode,
  identity?: RuntimeModeIdentity | null,
): void {
  if (isProtectedRuntimeMode(mode) && !canAccessProtectedRuntimeModes(identity)) {
    throw new Error(getProtectedRuntimeAccessMessage());
  }
}
