import { callAuthenticatedEdgeFunction } from './supabaseEdge';

interface SessionStats {
  profitLoss: number;
  profitLossPercent: number | null;
  totalTrades: number;
  profitableTrades: number;
  losingTrades: number;
  winRate: number;
  startTime: string;
  endTime: string;
  tradingMode?: string;
}

interface WebhookConfig {
  configured: boolean;
  webhook_url_masked: string | null;
  is_enabled: boolean;
  hourly_report_enabled: boolean;
}

export class DiscordWebhookService {
  static async getWebhookConfig(): Promise<WebhookConfig> {
    return await callAuthenticatedEdgeFunction<WebhookConfig>({
      functionName: 'discord-webhook',
      body: { action: 'get' },
    });
  }

  static async saveWebhook(
    webhookUrl: string | undefined,
    isEnabled: boolean,
    hourlyReportEnabled: boolean,
  ): Promise<WebhookConfig> {
    return await callAuthenticatedEdgeFunction<WebhookConfig>({
      functionName: 'discord-webhook',
      body: {
        action: 'save',
        is_enabled: isEnabled,
        hourly_report_enabled: hourlyReportEnabled,
        ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
      },
    });
  }

  static async testWebhook(
    webhookUrl: string | undefined,
    isEnabled = true,
    hourlyReportEnabled = false,
  ): Promise<boolean> {
    try {
      await callAuthenticatedEdgeFunction<{ success: boolean }>({
        functionName: 'discord-webhook',
        body: {
          action: 'test',
          is_enabled: isEnabled,
          hourly_report_enabled: hourlyReportEnabled,
          ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
        },
      });
      return true;
    } catch (error) {
      console.error('Discord webhook test failed:', error);
      return false;
    }
  }

  static async sendBotStarted(): Promise<boolean> {
    try {
      const result = await callAuthenticatedEdgeFunction<{ success?: boolean }>({
        functionName: 'discord-webhook',
        body: { action: 'notify_bot_started' },
      });
      return Boolean(result.success);
    } catch (error) {
      console.error('Discord bot-start webhook failed:', error);
      return false;
    }
  }

  static async sendBotStopped(stats: SessionStats): Promise<boolean> {
    try {
      const result = await callAuthenticatedEdgeFunction<{ success?: boolean }>({
        functionName: 'discord-webhook',
        body: {
          action: 'notify_bot_stopped',
          stats,
        },
      });
      return Boolean(result.success);
    } catch (error) {
      console.error('Discord bot-stop webhook failed:', error);
      return false;
    }
  }
}
