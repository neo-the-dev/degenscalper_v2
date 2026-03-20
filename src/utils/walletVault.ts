import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

type WalletVaultAction = 'status' | 'store' | 'export';
const WALLET_VAULT_VERSION = 2;

interface WalletVaultResponse {
  error?: string;
}

interface WalletVaultStatusResponse extends WalletVaultResponse {
  hasWallet: boolean;
  walletAddress: string | null;
  vaultVersion: number | null;
  updatedAt: string | null;
}

interface WalletVaultPayloadMetadata {
  version?: number;
  createdAt?: string;
  walletAddress?: string;
}

interface StoreWalletResponse extends WalletVaultResponse {
  success: boolean;
  walletAddress: string;
  vaultVersion: number;
  minPasswordLength: number;
}

interface ExportWalletResponse extends WalletVaultResponse {
  success: boolean;
  privateKey: string;
  walletAddress: string;
}

function getFunctionsErrorStatus(error: unknown): number | null {
  if (error instanceof FunctionsHttpError) {
    return error.context.status;
  }

  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
}

async function getFunctionsErrorMessage(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    let text = '';
    try {
      text = await error.context.text();
    } catch {
      text = '';
    }

    if (text) {
      try {
        const data = JSON.parse(text) as { error?: string; message?: string; details?: string };
        if (data.error && data.details) {
          return `${data.error}: ${data.details}`;
        }

        return data.error || data.message || text;
      } catch {
        return text;
      }
    }

    return `Wallet vault request failed (${error.context.status})`;
  }

  if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) {
    return 'Wallet vault endpoint is unreachable. Check deployment, network access, and CORS.';
  }

  return String((error as { message?: unknown } | null)?.message || error || 'Wallet vault request failed');
}

async function invokeWalletVaultAction<T extends WalletVaultResponse>(
  accessToken: string,
  action: WalletVaultAction,
  payload: Record<string, unknown> = {},
): Promise<T> {
  console.info('[walletVault] Invoking action', {
    action,
    hasAccessToken: Boolean(accessToken),
    walletAddress: typeof payload.walletAddress === 'string' ? payload.walletAddress : null,
  });

  const functionsClient = supabase.functions;
  functionsClient.setAuth(accessToken);

  const { data, error } = await functionsClient.invoke('wallet-vault', {
    body: {
      action,
      ...payload,
    },
  });

  if (error) {
    throw error;
  }

  return (data ?? {}) as T;
}

async function callWalletVault<T extends WalletVaultResponse>(
  action: WalletVaultAction,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();

  if (!session?.access_token) {
    console.warn('[walletVault] No active session when invoking action', { action });
    throw new Error('Not authenticated');
  }

  console.info('[walletVault] Using session for action', {
    action,
    userId: session.user.id,
    expiresAt: session.expires_at ?? null,
  });

  try {
    return await invokeWalletVaultAction<T>(session.access_token, action, payload);
  } catch (error) {
    const status = getFunctionsErrorStatus(error);
    console.warn('[walletVault] Action failed', {
      action,
      status,
      errorType: error instanceof Error ? error.name : typeof error,
    });

    if (status === 401 && session.refresh_token) {
      console.info('[walletVault] Refreshing session after 401', {
        action,
        userId: session.user.id,
      });
      const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession({
        refresh_token: session.refresh_token,
      });

      if (refreshError || !refreshed.session?.access_token) {
        console.error('[walletVault] Session refresh failed', {
          action,
          error: refreshError?.message || null,
        });
        throw new Error('Your session expired. Please log in again.');
      }

      console.info('[walletVault] Retrying action with refreshed session', {
        action,
        userId: refreshed.session.user.id,
        expiresAt: refreshed.session.expires_at ?? null,
      });

      return await invokeWalletVaultAction<T>(refreshed.session.access_token, action, payload);
    }

    throw new Error(await getFunctionsErrorMessage(error));
  }
}

function parseWalletVaultStatus(rawPayload: string | null | undefined): {
  vaultVersion: number | null;
  updatedAt: string | null;
} {
  if (!rawPayload) {
    return { vaultVersion: null, updatedAt: null };
  }

  try {
    const payload = JSON.parse(rawPayload) as WalletVaultPayloadMetadata;
    return {
      vaultVersion: typeof payload.version === 'number' ? payload.version : null,
      updatedAt: typeof payload.createdAt === 'string' ? payload.createdAt : null,
    };
  } catch {
    return { vaultVersion: null, updatedAt: null };
  }
}

export async function getWalletVaultStatus(): Promise<WalletVaultStatusResponse> {
  const { data: { session } } = await supabase.auth.getSession();

  if (!session?.access_token) {
    return {
      hasWallet: false,
      walletAddress: null,
      vaultVersion: null,
      updatedAt: null,
    };
  }

  const { data, error } = await supabase
    .from('user_wallets')
    .select('wallet_address, encrypted_private_key, created_at')
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Failed to load wallet vault status');
  }

  const { vaultVersion, updatedAt } = parseWalletVaultStatus(data?.encrypted_private_key);
  const hasWallet = Boolean(
    data?.wallet_address &&
    vaultVersion === WALLET_VAULT_VERSION,
  );

  return {
    hasWallet,
    walletAddress: hasWallet ? data?.wallet_address ?? null : null,
    vaultVersion: hasWallet ? vaultVersion : null,
    updatedAt: updatedAt || data?.created_at || null,
  };
}

export async function storeWalletInVault(params: {
  privateKey: string;
  walletAddress: string;
  passwordOne: string;
  passwordTwo: string;
}): Promise<StoreWalletResponse> {
  return await callWalletVault<StoreWalletResponse>('store', params);
}

export async function exportWalletFromVault(params: {
  passwordOne: string;
  passwordTwo: string;
}): Promise<ExportWalletResponse> {
  return await callWalletVault<ExportWalletResponse>('export', params);
}
