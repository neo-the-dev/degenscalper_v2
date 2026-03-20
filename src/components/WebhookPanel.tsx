import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Webhook, TestTube, Save, Loader, Clock } from 'lucide-react';
import { DiscordWebhookService } from '../utils/discordWebhook';

export function WebhookPanel() {
  const { user } = useAuth();
  const [webhookUrl, setWebhookUrl] = useState('');
  const [savedWebhookMask, setSavedWebhookMask] = useState<string | null>(null);
  const [isEnabled, setIsEnabled] = useState(false);
  const [hourlyReportEnabled, setHourlyReportEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const loadWebhookConfig = useCallback(async () => {
    if (!user) return;

    try {
      const data = await DiscordWebhookService.getWebhookConfig();
      setSavedWebhookMask(data.webhook_url_masked || null);
      setWebhookUrl('');
      setIsEnabled(data.is_enabled);
      setHourlyReportEnabled(data.hourly_report_enabled ?? false);
    } catch (error) {
      console.error('Failed to load webhook config:', error);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadWebhookConfig();
  }, [loadWebhookConfig]);

  async function saveWebhook() {
    if (!user) return;

    if (!webhookUrl.trim() && !savedWebhookMask) {
      setMessage({ text: 'Please enter a webhook URL', type: 'error' });
      return;
    }

    if (webhookUrl.trim() && !webhookUrl.includes('discord.com/api/webhooks/')) {
      setMessage({ text: 'Invalid Discord webhook URL format', type: 'error' });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const config = await DiscordWebhookService.saveWebhook(
        webhookUrl.trim() || undefined,
        isEnabled,
        hourlyReportEnabled,
      );
      setSavedWebhookMask(config.webhook_url_masked || null);
      setWebhookUrl('');
      setMessage({ text: 'Webhook saved successfully!', type: 'success' });
    } catch (error: any) {
      setMessage({ text: `Failed to save webhook: ${error.message}`, type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function testWebhook() {
    if (!webhookUrl.trim() && !savedWebhookMask) {
      setMessage({ text: 'Please enter a webhook URL first', type: 'error' });
      return;
    }

    if (webhookUrl.trim() && !webhookUrl.includes('discord.com/api/webhooks/')) {
      setMessage({ text: 'Invalid Discord webhook URL format', type: 'error' });
      return;
    }

    setTesting(true);
    setMessage(null);

    try {
      const success = await DiscordWebhookService.testWebhook(
        webhookUrl.trim() || undefined,
        isEnabled,
        hourlyReportEnabled,
      );

      if (success) {
        setMessage({ text: 'Test message sent! Check your Discord channel.', type: 'success' });
      } else {
        setMessage({ text: 'Failed to send test message. Check your webhook URL.', type: 'error' });
      }
    } catch (error: any) {
      setMessage({ text: `Test failed: ${error.message}`, type: 'error' });
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <div className="p-4 md:p-8">
        <div className="flex items-center justify-center py-12">
          <Loader className="w-6 h-6 animate-spin text-white/50" />
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 space-y-6">
      <div>
        <h2 className="text-xl md:text-2xl font-mono mb-2">DISCORD WEBHOOK</h2>
        <p className="text-sm font-mono text-white/70">
          Receive real-time trading notifications in your Discord server
        </p>
      </div>

      <div className="border border-white/20 p-6 space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-mono text-sm font-bold mb-1">ENABLE NOTIFICATIONS</h3>
            <p className="text-xs font-mono text-white/70">
              Toggle webhook notifications on or off
            </p>
          </div>
          <button
            onClick={() => setIsEnabled(!isEnabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              isEnabled ? 'bg-green-500' : 'bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                isEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div>
          <label className="block font-mono text-sm font-bold mb-2">
            WEBHOOK URL
          </label>
          <input
            type="text"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder={savedWebhookMask || 'https://discord.com/api/webhooks/...'}
            className="w-full bg-black border border-white/20 px-4 py-2 font-mono text-sm text-white placeholder-white/30 focus:outline-none focus:border-white/40"
          />
          <p className="text-xs font-mono text-white/50 mt-2">
            Create a webhook in your Discord server settings -&gt; Integrations -&gt; Webhooks
          </p>
          {savedWebhookMask && (
            <p className="text-xs font-mono text-cyan-400 mt-2">
              Stored webhook: {savedWebhookMask}
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            onClick={testWebhook}
            disabled={testing || (!webhookUrl.trim() && !savedWebhookMask)}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 font-mono text-sm bg-blue-500 hover:bg-blue-600 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {testing ? (
              <>
                <Loader className="w-4 h-4 animate-spin" />
                TESTING...
              </>
            ) : (
              <>
                <TestTube className="w-4 h-4" />
                TEST WEBHOOK
              </>
            )}
          </button>

          <button
            onClick={saveWebhook}
            disabled={saving || (!webhookUrl.trim() && !savedWebhookMask)}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 font-mono text-sm bg-green-500 hover:bg-green-600 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {saving ? (
              <>
                <Loader className="w-4 h-4 animate-spin" />
                SAVING...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                SAVE WEBHOOK
              </>
            )}
          </button>
        </div>

        {message && (
          <div
            className={`p-4 font-mono text-sm ${
              message.type === 'success'
                ? 'bg-green-500/10 border border-green-500/50 text-green-400'
                : message.type === 'error'
                ? 'bg-red-500/10 border border-red-500/50 text-red-400'
                : 'bg-blue-500/10 border border-blue-500/50 text-blue-400'
            }`}
          >
            {message.text}
          </div>
        )}
      </div>

      <div className="border border-white/20 p-6">
        <h3 className="font-mono text-sm font-bold mb-4 flex items-center gap-2">
          <Webhook className="w-4 h-4" />
          NOTIFICATION EVENTS
        </h3>
        <div className="space-y-3 text-xs font-mono text-white/70">
          <div className="flex items-start gap-3">
            <span className="text-green-400">*</span>
            <div>
              <span className="text-white font-bold">Bot Started</span> - Sent when trading bot starts with timestamp
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="text-blue-400">*</span>
            <div>
              <span className="text-white font-bold">Trade Opened</span> - Details about new position including entry price, shares, and invested amount
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="text-yellow-400">*</span>
            <div>
              <span className="text-white font-bold">Trade Closed</span> - Exit details with profit/loss, percentage gain, and received amount
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="text-red-400">*</span>
            <div>
              <span className="text-white font-bold">Bot Stopped</span> - Session summary with total P/L, trade count, win rate, and statistics
            </div>
          </div>
        </div>
      </div>

      <div className="border border-white/20 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Clock className="w-5 h-5 text-cyan-400" />
            <div>
              <h3 className="font-mono text-sm font-bold">HOURLY REPORTS</h3>
              <p className="text-xs font-mono text-white/70 mt-1">
                Receive hourly trading summaries with balance, trades, win rate, and P&amp;L
              </p>
            </div>
          </div>
          <button
            onClick={() => setHourlyReportEnabled(!hourlyReportEnabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              hourlyReportEnabled ? 'bg-cyan-500' : 'bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                hourlyReportEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
        {hourlyReportEnabled && (
          <div className="mt-4 p-3 bg-cyan-500/10 border border-cyan-500/30 text-xs font-mono text-cyan-300">
            Hourly reports include: Start balance, total trades, win rate, realized P&amp;L, unrealized P&amp;L, total P&amp;L, and trading mode (Paper/Live)
          </div>
        )}
      </div>

      <div className="bg-blue-500/10 border border-blue-500/50 p-4">
        <h4 className="font-mono text-sm font-bold text-blue-400 mb-2">HOW TO GET YOUR WEBHOOK URL</h4>
        <ol className="list-decimal list-inside space-y-1 text-xs font-mono text-white/70">
          <li>Open your Discord server</li>
          <li>Go to Server Settings -&gt; Integrations -&gt; Webhooks</li>
          <li>Click "New Webhook" or select an existing one</li>
          <li>Choose the channel where you want notifications</li>
          <li>Copy the webhook URL and paste it above</li>
          <li>Click "Test Webhook" to verify it works</li>
          <li>Enable notifications and save</li>
        </ol>
      </div>
    </div>
  );
}
