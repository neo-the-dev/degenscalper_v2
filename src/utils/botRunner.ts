import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunction } from './supabaseEdge';

const WORKER_INTERVAL = 30000;

export class BotRunner {
  private static intervalId: NodeJS.Timeout | null = null;
  private static userId: string | null = null;
  private static isRunning = false;

  static async start(userId: string): Promise<void> {
    if (this.isRunning && this.userId === userId) {
      console.log('Bot runner already active for this user');
      return;
    }

    this.stop();

    this.userId = userId;
    this.isRunning = true;

    console.log('Starting bot runner with 30-second intervals');

    await this.runCycle();

    this.intervalId = setInterval(async () => {
      await this.runCycle();
    }, WORKER_INTERVAL);
  }

  static stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    this.userId = null;
    console.log('Bot runner stopped');
  }

  private static async runCycle(): Promise<void> {
    if (!this.userId) return;

    try {
      const { data: config } = await supabase
        .from('trading_configs')
        .select('is_active')
        .eq('user_id', this.userId)
        .maybeSingle();

      if (!config?.is_active) {
        console.log('Bot is not active in database, stopping runner');
        this.stop();
        return;
      }

      const result = await callAuthenticatedEdgeFunction<Record<string, unknown>>({
        functionName: 'trading-worker',
        body: { userId: this.userId },
      });
      console.log('Trading cycle completed:', result);
    } catch (error) {
      console.error('Bot runner cycle error:', error);
      if (error instanceof Error && error.message.toLowerCase().includes('session')) {
        this.stop();
      }
    }
  }

  static getStatus(): { isRunning: boolean; userId: string | null } {
    return {
      isRunning: this.isRunning,
      userId: this.userId,
    };
  }
}
