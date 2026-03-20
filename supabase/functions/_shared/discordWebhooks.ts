import {
  decryptUserScopedSecret,
  encryptUserScopedSecret,
  isEncryptedSecret,
} from "./secretStorage.ts";

const DISCORD_WEBHOOK_SCOPE = "discord-webhook-url";

export interface DiscordWebhookRow {
  id?: string;
  user_id: string;
  webhook_url: string | null;
  is_enabled: boolean;
  hourly_report_enabled?: boolean | null;
  last_hourly_report_at?: string | null;
  hourly_report_data?: Record<string, unknown> | null;
}

export interface DiscordWebhookConfig {
  hasWebhook: boolean;
  webhookUrl: string | null;
  webhookUrlMasked: string | null;
  isEnabled: boolean;
  hourlyReportEnabled: boolean;
  lastHourlyReportAt: string | null;
  hourlyReportData: Record<string, unknown> | null;
}

export function normalizeDiscordWebhookUrl(value: string): string {
  const trimmed = String(value || "").trim();
  if (!trimmed) {
    throw new Error("Please enter a Discord webhook URL.");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Discord webhook URL is not a valid URL.");
  }

  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== "https:") {
    throw new Error("Discord webhook URL must use HTTPS.");
  }

  if (hostname !== "discord.com" && hostname !== "discordapp.com") {
    throw new Error("Discord webhook URL must point to discord.com.");
  }

  if (!/^\/api\/webhooks\/[^/]+\/[^/]+$/i.test(url.pathname)) {
    throw new Error("Discord webhook URL format is invalid.");
  }

  return url.toString();
}

export function maskDiscordWebhookUrl(url: string | null): string | null {
  if (!url) return null;

  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const webhookId = parts[2] || "webhook";
    const token = parts[3] || "";
    const maskedToken = token.length > 8
      ? `${token.slice(0, 4)}...${token.slice(-4)}`
      : "***";
    return `${parsed.origin}/api/webhooks/${webhookId}/${maskedToken}`;
  } catch {
    return "Configured";
  }
}

async function encryptDiscordWebhookUrl(userId: string, webhookUrl: string): Promise<string> {
  const normalized = normalizeDiscordWebhookUrl(webhookUrl);
  return await encryptUserScopedSecret(
    userId,
    DISCORD_WEBHOOK_SCOPE,
    normalized,
    "discord-webhook-url",
  );
}

export async function resolveDiscordWebhookUrl(
  supabase: any,
  userId: string,
  storedValue: unknown,
): Promise<string | null> {
  const decrypted = await decryptUserScopedSecret(
    userId,
    DISCORD_WEBHOOK_SCOPE,
    storedValue,
    "discord-webhook-url",
  );

  if (!decrypted) {
    return null;
  }

  const normalized = normalizeDiscordWebhookUrl(decrypted);

  if (!isEncryptedSecret(storedValue)) {
    try {
      const encrypted = await encryptDiscordWebhookUrl(userId, normalized);
      await supabase
        .from("discord_webhooks")
        .update({ webhook_url: encrypted })
        .eq("user_id", userId);
    } catch (migrationError) {
      console.warn("[discord-webhooks] Failed to migrate plaintext webhook URL", {
        userId,
        message: migrationError instanceof Error ? migrationError.message : String(migrationError),
      });
    }
  }

  return normalized;
}

export async function loadDiscordWebhookConfig(
  supabase: any,
  userId: string,
): Promise<DiscordWebhookConfig> {
  const { data } = await supabase
    .from("discord_webhooks")
    .select("user_id, webhook_url, is_enabled, hourly_report_enabled, last_hourly_report_at, hourly_report_data")
    .eq("user_id", userId)
    .maybeSingle();

  const webhookUrl = data
    ? await resolveDiscordWebhookUrl(supabase, userId, data.webhook_url)
    : null;

  return {
    hasWebhook: Boolean(webhookUrl),
    webhookUrl,
    webhookUrlMasked: maskDiscordWebhookUrl(webhookUrl),
    isEnabled: Boolean(data?.is_enabled),
    hourlyReportEnabled: Boolean(data?.hourly_report_enabled),
    lastHourlyReportAt: data?.last_hourly_report_at || null,
    hourlyReportData: (data?.hourly_report_data as Record<string, unknown> | null) || null,
  };
}

export async function saveDiscordWebhookConfig(
  supabase: any,
  userId: string,
  input: {
    webhookUrl?: string | null;
    isEnabled?: boolean;
    hourlyReportEnabled?: boolean;
  },
): Promise<DiscordWebhookConfig> {
  const existing = await loadDiscordWebhookConfig(supabase, userId);
  const nextWebhookUrl = input.webhookUrl !== undefined
    ? String(input.webhookUrl || "").trim()
    : (existing.webhookUrl || "");

  if (!nextWebhookUrl) {
    throw new Error("Please provide a Discord webhook URL before saving.");
  }

  const encryptedUrl = await encryptDiscordWebhookUrl(userId, nextWebhookUrl);

  await supabase
    .from("discord_webhooks")
    .upsert({
      user_id: userId,
      webhook_url: encryptedUrl,
      is_enabled: input.isEnabled ?? existing.isEnabled,
      hourly_report_enabled: input.hourlyReportEnabled ?? existing.hourlyReportEnabled,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });

  return await loadDiscordWebhookConfig(supabase, userId);
}

export async function sendDiscordWebhookMessage(
  webhookUrl: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; body: string }> {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const body = await response.text();
  return { ok: response.ok, status: response.status, body };
}
