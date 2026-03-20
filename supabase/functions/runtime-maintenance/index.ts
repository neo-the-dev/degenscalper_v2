import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { jsonResponse, requireInternalScheduler } from "../_shared/auth.ts";
import { encryptUserScopedSecret, isEncryptedSecret } from "../_shared/secretStorage.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Bot-Scheduler-Token",
};

const POLYMARKET_API_CRED_SCOPE = "polymarket-api-cred";
const DISCORD_WEBHOOK_SCOPE = "discord-webhook-url";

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

async function migrateLegacyPolymarketCreds(supabase: any): Promise<number> {
  const { data: rows, error } = await supabase
    .from("trading_configs")
    .select("user_id, poly_api_key, poly_api_secret, poly_api_passphrase")
    .not("poly_api_key", "is", null);

  if (error) {
    throw error;
  }

  let migrated = 0;
  for (const row of rows || []) {
    if (
      !row?.user_id ||
      !row?.poly_api_key ||
      !row?.poly_api_secret ||
      !row?.poly_api_passphrase ||
      (isEncryptedSecret(row.poly_api_key) &&
        isEncryptedSecret(row.poly_api_secret) &&
        isEncryptedSecret(row.poly_api_passphrase))
    ) {
      continue;
    }

    const [encryptedKey, encryptedSecret, encryptedPassphrase] = await Promise.all([
      encryptUserScopedSecret(row.user_id, POLYMARKET_API_CRED_SCOPE, row.poly_api_key, "polymarket-api-key"),
      encryptUserScopedSecret(row.user_id, POLYMARKET_API_CRED_SCOPE, row.poly_api_secret, "polymarket-api-secret"),
      encryptUserScopedSecret(row.user_id, POLYMARKET_API_CRED_SCOPE, row.poly_api_passphrase, "polymarket-api-passphrase"),
    ]);

    await supabase
      .from("trading_configs")
      .update({
        poly_api_key: encryptedKey,
        poly_api_secret: encryptedSecret,
        poly_api_passphrase: encryptedPassphrase,
      })
      .eq("user_id", row.user_id);

    migrated += 1;
  }

  return migrated;
}

async function migrateLegacyDiscordWebhooks(supabase: any): Promise<number> {
  const { data: rows, error } = await supabase
    .from("discord_webhooks")
    .select("user_id, webhook_url")
    .not("webhook_url", "is", null);

  if (error) {
    throw error;
  }

  let migrated = 0;
  for (const row of rows || []) {
    if (!row?.user_id || !row?.webhook_url || isEncryptedSecret(row.webhook_url)) {
      continue;
    }

    const encryptedUrl = await encryptUserScopedSecret(
      row.user_id,
      DISCORD_WEBHOOK_SCOPE,
      row.webhook_url,
      "discord-webhook-url",
    );

    await supabase
      .from("discord_webhooks")
      .update({ webhook_url: encryptedUrl })
      .eq("user_id", row.user_id);

    migrated += 1;
  }

  return migrated;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    let requestBody: Record<string, unknown> = {};
    try {
      requestBody = await req.json();
    } catch {
      requestBody = {};
    }

    const schedulerAuth = await requireInternalScheduler(
      req,
      corsHeaders,
      String(requestBody.scheduler_token || new URL(req.url).searchParams.get("scheduler_token") || ""),
    );
    if (schedulerAuth.errorResponse) {
      return schedulerAuth.errorResponse;
    }

    const supabase = getSupabaseAdmin();
    const [polymarketCredsMigrated, discordWebhooksMigrated] = await Promise.all([
      migrateLegacyPolymarketCreds(supabase),
      migrateLegacyDiscordWebhooks(supabase),
    ]);

    return jsonResponse({
      success: true,
      polymarket_creds_migrated: polymarketCredsMigrated,
      discord_webhooks_migrated: discordWebhooksMigrated,
    }, corsHeaders);
  } catch (error: any) {
    console.error("[runtime-maintenance] Error:", error);
    return jsonResponse(
      { error: error?.message || "Internal server error" },
      corsHeaders,
      500,
    );
  }
});
