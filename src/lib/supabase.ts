import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  },
});

export type User = {
  id: string;
  email: string;
  username: string;
  created_at: string;
  updated_at: string;
};

export type UserWallet = {
  id: string;
  user_id: string;
  encrypted_private_key: string;
  wallet_address: string;
  vault_version?: number;
  created_at: string;
  updated_at?: string;
};

export type TradingConfig = {
  id: string;
  user_id: string;
  config_data: any;
  is_active: boolean;
  dry_run: boolean;
  runtime_mode?: string;
  created_at: string;
  updated_at: string;
};

export type Trade = {
  id: string;
  user_id: string;
  market_id: string;
  asset: string;
  market_type: string;
  direction: string;
  entry_price: number;
  exit_price?: number;
  quantity: number;
  fee_paid: number;
  profit_loss: number;
  status: 'OPEN' | 'CLOSED' | 'REDEEMED';
  entry_time: string;
  exit_time?: string;
  trigger_type?: string;
  reversal_prob?: number;
  created_at: string;
};

export type Position = {
  id: string;
  user_id: string;
  trade_id?: string;
  market_id: string;
  asset: string;
  market_type: string;
  direction: string;
  quantity: number;
  entry_price: number;
  current_price: number;
  runtime_mode?: string;
  exit_price?: number | null;
  profit_loss?: number | null;
  unrealized_pnl: number;
  is_dry_run?: boolean;
  settled?: boolean;
  won?: boolean | null;
  order_id?: string | null;
  target_price?: number | null;
  opening_price?: number | null;
  market_end_time?: string | null;
  final_crypto_price?: number | null;
  entry_asset_price?: number | null;
  exit_asset_price?: number | null;
  entry_reversal_prob?: number | null;
  exit_reversal_prob?: number | null;
  entry_time_left?: number | null;
  closed_at?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type TradingLog = {
  id: string;
  user_id: string;
  runtime_mode?: string;
  log_level: 'INFO' | 'WARNING' | 'ERROR' | 'TRADE';
  message: string;
  metadata: any;
  created_at: string;
};

export type PlatformFee = {
  id: string;
  user_id: string;
  trade_id?: string;
  fee_type: 'BUY' | 'SELL' | 'REDEEM';
  amount: number;
  created_at: string;
};
