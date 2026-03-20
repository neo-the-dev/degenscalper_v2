import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunctionRaw } from './supabaseEdge';

export interface TradingAccessResult {
  success: boolean;
  message: string;
  walletAddress?: string;
  funderAddress?: string;
  signatureType?: number;
}

export async function fetchTradingAccess(
  userId: string,
  options: { forceRefresh?: boolean } = {},
): Promise<TradingAccessResult> {
  try {
    void options;

    const { data, response, text } = await callAuthenticatedEdgeFunctionRaw<{
      error?: string;
      message?: string;
      walletAddress?: string;
      funderAddress?: string;
      signatureType?: number;
    }>({
      functionName: 'polymarket-auth',
      body: { action: 'derive', user_id: userId },
      throwOnError: false,
    });

    console.log(`polymarket-auth response [${response.status}]:`, text);

    if (!response.ok) {
      const errMsg = data?.error || text || `Request failed (${response.status})`;
      console.error('Server-side credential derivation failed:', errMsg);
      await clearApiCredentials(userId);
      return {
        success: false,
        message: errMsg,
      };
    }

    console.log('Polymarket API credentials derived via server');
    return {
      success: true,
      message: data?.message || 'Credentials derived and stored',
      walletAddress: data?.walletAddress,
      funderAddress: data?.funderAddress,
      signatureType: data?.signatureType,
    };
  } catch (error) {
    console.error('Failed to derive API credentials:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to derive API credentials.',
    };
  }
}

export async function deriveAndStoreApiCredentials(userId: string): Promise<boolean> {
  const result = await fetchTradingAccess(userId);
  return result.success;
}

export async function clearApiCredentials(userId: string): Promise<void> {
  await supabase
    .from('trading_configs')
    .update({
      poly_api_key: null,
      poly_api_secret: null,
      poly_api_passphrase: null,
    })
    .eq('user_id', userId);
}
