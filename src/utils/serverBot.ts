import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunction } from './supabaseEdge';
import type { RuntimeMode } from './runtimeMode';

interface TradingBotResponse {
  success?: boolean;
  message?: string;
  session_id?: string;
  isActive?: boolean;
  active_session_id?: string | null;
  runtime_mode?: RuntimeMode | null;
  runtime_label?: string | null;
  runtime_namespace?: string | null;
  runtime_status_key?: string | null;
  runtime_lock_key?: string | null;
  shadow_skip_count?: number;
  canary_rejection_count?: number;
  stopped_sessions?: number;
}

export interface TradingBotStatus {
  isActive: boolean;
  sessionId: string | null;
  runtimeMode: RuntimeMode | null;
  runtimeLabel: string | null;
  runtimeNamespace: string | null;
  runtimeStatusKey: string | null;
  runtimeLockKey: string | null;
  shadowSkipCount: number;
  canaryRejectionCount: number;
}

export class ServerBotService {
  static async startBot(
    userId: string,
    runtimeMode?: RuntimeMode,
  ): Promise<{ success: boolean; message: string; session_id?: string; runtime_mode?: RuntimeMode | null; runtime_label?: string | null }> {
    try {
      const result = await callAuthenticatedEdgeFunction<TradingBotResponse>({
        functionName: 'trading-bot',
        body: { action: 'start', userId, runtime_mode: runtimeMode },
      });

      return {
        success: Boolean(result.success),
        message: result.message || 'Bot started',
        session_id: result.session_id,
        runtime_mode: result.runtime_mode ?? runtimeMode ?? null,
        runtime_label: result.runtime_label ?? null,
      };
    } catch (error: any) {
      console.error('Failed to start bot:', error);
      return { success: false, message: error.message };
    }
  }

  static async stopBot(
    userId: string,
    runtimeMode?: RuntimeMode,
  ): Promise<{ success: boolean; message: string; session_id?: string; runtime_mode?: RuntimeMode | null }> {
    try {
      const result = await callAuthenticatedEdgeFunction<TradingBotResponse>({
        functionName: 'trading-bot',
        body: { action: 'stop', userId, runtime_mode: runtimeMode },
      });

      return {
        success: Boolean(result.success),
        message: result.message || 'Bot stopped',
        session_id: result.session_id,
        runtime_mode: result.runtime_mode ?? runtimeMode ?? null,
      };
    } catch (error: any) {
      console.error('Failed to stop bot:', error);
      return { success: false, message: error.message };
    }
  }

  static async getBotStatus(userId: string, runtimeMode?: RuntimeMode): Promise<TradingBotStatus> {
    try {
      const result = await callAuthenticatedEdgeFunction<TradingBotResponse>({
        functionName: 'trading-bot',
        body: { action: 'status', userId, runtime_mode: runtimeMode },
      });
      return {
        isActive: Boolean(result.isActive),
        sessionId: result.active_session_id ?? null,
        runtimeMode: result.runtime_mode ?? runtimeMode ?? null,
        runtimeLabel: result.runtime_label ?? null,
        runtimeNamespace: result.runtime_namespace ?? null,
        runtimeStatusKey: result.runtime_status_key ?? null,
        runtimeLockKey: result.runtime_lock_key ?? null,
        shadowSkipCount: Number(result.shadow_skip_count || 0),
        canaryRejectionCount: Number(result.canary_rejection_count || 0),
      };
    } catch (error) {
      console.error('Failed to get bot status:', error);
      return {
        isActive: false,
        sessionId: null,
        runtimeMode: runtimeMode ?? null,
        runtimeLabel: null,
        runtimeNamespace: null,
        runtimeStatusKey: null,
        runtimeLockKey: null,
        shadowSkipCount: 0,
        canaryRejectionCount: 0,
      };
    }
  }

  static subscribeToBotStatus(
    userId: string,
    callback: (status: TradingBotStatus) => void,
    runtimeMode?: RuntimeMode,
  ): () => void {
    const channel = supabase
      .channel(`bot-status-${userId}-${runtimeMode || 'all'}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'bot_sessions',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          void this.getBotStatus(userId, runtimeMode).then((status) => {
            callback(status);
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }
}
