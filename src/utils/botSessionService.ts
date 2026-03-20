import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunction } from './supabaseEdge';
import type { RuntimeMode } from './runtimeMode';

export interface BotSession {
  id: string;
  user_id: string;
  is_active: boolean;
  started_at: string;
  stopped_at: string | null;
  runtime_mode?: RuntimeMode;
  runtime_namespace?: string;
  config_snapshot: any;
  enabled_assets: string[];
  enabled_market_types: string[];
  last_poll_at: string | null;
  shadow_skip_count?: number;
  canary_rejection_count?: number;
}

/**
 * Create a new active bot session for the user
 */
export async function createBotSession(
  userId: string,
  configSnapshot: any,
  enabledAssets: string[],
  enabledMarketTypes: string[],
): Promise<BotSession | null> {
  try {
    await deactivateAllUserSessions(userId);

    const { data, error } = await supabase
      .from('bot_sessions')
      .insert({
        user_id: userId,
        is_active: true,
        started_at: new Date().toISOString(),
        config_snapshot: configSnapshot,
        enabled_assets: enabledAssets,
        enabled_market_types: enabledMarketTypes,
      })
      .select()
      .single();

    if (error) {
      console.error('Error creating bot session:', error);
      return null;
    }

    console.log('Bot session created:', data.id);
    return data as BotSession;
  } catch (error) {
    console.error('Failed to create bot session:', error);
    return null;
  }
}

/**
 * Get the active bot session for a user
 */
export async function getActiveBotSession(userId: string, runtimeMode?: RuntimeMode): Promise<BotSession | null> {
  try {
    const { data, error } = await supabase
      .from('bot_sessions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('started_at', { ascending: false })
      .limit(20);

    if (error) {
      console.error('Error fetching active bot session:', error);
      return null;
    }

    const activeSession = (data || []).find((session: any) => {
      if (!runtimeMode) return true;
      const sessionMode = session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || 'dry_run';
      return sessionMode === runtimeMode;
    }) || null;

    return activeSession as BotSession | null;
  } catch (error) {
    console.error('Failed to get active bot session:', error);
    return null;
  }
}

/**
 * Deactivate a specific bot session
 */
export async function deactivateBotSession(sessionId: string): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('bot_sessions')
      .update({
        is_active: false,
        stopped_at: new Date().toISOString(),
      })
      .eq('id', sessionId);

    if (error) {
      console.error('Error deactivating bot session:', error);
      return false;
    }

    console.log('Bot session deactivated:', sessionId);
    return true;
  } catch (error) {
    console.error('Failed to deactivate bot session:', error);
    return false;
  }
}

/**
 * Deactivate all active sessions for a user
 */
export async function deactivateAllUserSessions(userId: string): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('bot_sessions')
      .update({
        is_active: false,
        stopped_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('is_active', true);

    if (error) {
      console.error('Error deactivating user sessions:', error);
      return false;
    }

    console.log('All user sessions deactivated');
    return true;
  } catch (error) {
    console.error('Failed to deactivate user sessions:', error);
    return false;
  }
}

/**
 * Trigger the server-side worker to start polling immediately
 */
export async function triggerWorkerPoll(): Promise<boolean> {
  try {
    const result = await callAuthenticatedEdgeFunction<Record<string, unknown>>({
      functionName: 'live-market-worker',
    });
    console.log('Worker triggered successfully:', result);
    return true;
  } catch (error) {
    console.error('Failed to trigger worker:', error);
    return false;
  }
}
