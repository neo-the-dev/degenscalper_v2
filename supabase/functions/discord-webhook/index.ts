import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { jsonResponse, requireAuthenticatedUser } from "../_shared/auth.ts";
import {
  loadDiscordWebhookConfig,
  normalizeDiscordWebhookUrl,
  saveDiscordWebhookConfig,
  sendDiscordWebhookMessage,
} from "../_shared/discordWebhooks.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const WEBHOOK_USERNAME = "DegenScalper Poly Bot";
const WEBHOOK_AVATAR = "https://files.catbox.moe/lj3rlh.png";
const WEBHOOK_FOOTER = "DegenScalper by DegenStudios";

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

function getSupabaseAdmin() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing Supabase service-role environment variables");
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function buildPayload(embed: Record<string, unknown>): Record<string, unknown> {
  return {
    embeds: [embed],
    username: WEBHOOK_USERNAME,
    avatar_url: WEBHOOK_AVATAR,
  };
}

function buildBotStartedPayload(): Record<string, unknown> {
  const now = new Date();
  const localTime = now.toLocaleString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  return buildPayload({
    title: "Bot Started",
    description: `Trading bot started at **${localTime}**`,
    color: 0x00ff00,
    timestamp: now.toISOString(),
    footer: {
      text: WEBHOOK_FOOTER,
    },
  });
}

function buildBotStoppedPayload(stats: SessionStats): Record<string, unknown> {
  const now = new Date();
  const profitColor = stats.profitLoss >= 0 ? 0x00ff00 : 0xff0000;
  const profitLossText = stats.profitLossPercent === null
    ? `**$${stats.profitLoss.toFixed(2)}** (N/A)`
    : `**$${stats.profitLoss.toFixed(2)}** (${stats.profitLossPercent >= 0 ? "+" : ""}${stats.profitLossPercent.toFixed(2)}%)`;

  return buildPayload({
    title: "Bot Stopped",
    description: "Trading session ended",
    color: profitColor,
    fields: [
      ...(stats.tradingMode
        ? [{
            name: "Mode",
            value: `**${stats.tradingMode}**`,
            inline: true,
          }]
        : []),
      {
        name: "Session P/L",
        value: profitLossText,
        inline: true,
      },
      {
        name: "Total Trades",
        value: `**${stats.totalTrades}**`,
        inline: true,
      },
      {
        name: "Win Rate",
        value: `**${stats.winRate.toFixed(1)}%**`,
        inline: true,
      },
      {
        name: "Profitable",
        value: `**${stats.profitableTrades}**`,
        inline: true,
      },
      {
        name: "Losses",
        value: `**${stats.losingTrades}**`,
        inline: true,
      },
      {
        name: "Duration",
        value: `**${stats.startTime}** - **${stats.endTime}**`,
        inline: false,
      },
    ],
    timestamp: now.toISOString(),
    footer: {
      text: WEBHOOK_FOOTER,
    },
  });
}

function buildTestPayload(): Record<string, unknown> {
  return buildPayload({
    title: "Webhook Test Successful",
    description: "Your Discord webhook is configured correctly and ready to receive trading notifications.",
    color: 0x00ff00,
    timestamp: new Date().toISOString(),
    footer: {
      text: WEBHOOK_FOOTER,
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const auth = await requireAuthenticatedUser(req, corsHeaders);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    const supabase = getSupabaseAdmin();
    let requestBody: Record<string, unknown> = {};
    try {
      requestBody = await req.json();
    } catch {
      requestBody = {};
    }

    const action = String(requestBody.action || "get").trim().toLowerCase();
    const userId = auth.user.id;

    if (action === "get") {
      const config = await loadDiscordWebhookConfig(supabase, userId);
      return jsonResponse({
        configured: config.hasWebhook,
        webhook_url_masked: config.webhookUrlMasked,
        is_enabled: config.isEnabled,
        hourly_report_enabled: config.hourlyReportEnabled,
      }, corsHeaders);
    }

    if (action === "save") {
      const config = await saveDiscordWebhookConfig(supabase, userId, {
        webhookUrl: requestBody.webhook_url as string | null | undefined,
        isEnabled: requestBody.is_enabled === undefined ? undefined : Boolean(requestBody.is_enabled),
        hourlyReportEnabled: requestBody.hourly_report_enabled === undefined
          ? undefined
          : Boolean(requestBody.hourly_report_enabled),
      });

      return jsonResponse({
        success: true,
        configured: config.hasWebhook,
        webhook_url_masked: config.webhookUrlMasked,
        is_enabled: config.isEnabled,
        hourly_report_enabled: config.hourlyReportEnabled,
      }, corsHeaders);
    }

    if (action === "test") {
      const explicitUrl = String(requestBody.webhook_url || "").trim();
      const config = explicitUrl
        ? {
            webhookUrl: normalizeDiscordWebhookUrl(explicitUrl),
          }
        : await loadDiscordWebhookConfig(supabase, userId);

      if (!config.webhookUrl) {
        return jsonResponse({ error: "No Discord webhook is configured." }, corsHeaders, 400);
      }

      const result = await sendDiscordWebhookMessage(config.webhookUrl, buildTestPayload());
      if (!result.ok) {
        return jsonResponse({
          error: `Discord rejected the test webhook (${result.status}). ${result.body || "No response body."}`,
        }, corsHeaders, 400);
      }

      return jsonResponse({ success: true }, corsHeaders);
    }

    if (action === "notify_bot_started" || action === "notify_bot_stopped") {
      const config = await loadDiscordWebhookConfig(supabase, userId);
      if (!config.hasWebhook || !config.isEnabled || !config.webhookUrl) {
        return jsonResponse({ success: false, skipped: true }, corsHeaders);
      }

      const payload = action === "notify_bot_started"
        ? buildBotStartedPayload()
        : buildBotStoppedPayload(requestBody.stats as SessionStats);

      const result = await sendDiscordWebhookMessage(config.webhookUrl, payload);
      if (!result.ok) {
        return jsonResponse({
          success: false,
          error: `Discord rejected the webhook (${result.status}). ${result.body || "No response body."}`,
        }, corsHeaders, 400);
      }

      return jsonResponse({ success: true }, corsHeaders);
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, corsHeaders, 400);
  } catch (error: any) {
    console.error("[discord-webhook] Error:", error);
    return jsonResponse(
      { error: error?.message || "Internal server error" },
      corsHeaders,
      500,
    );
  }
});
