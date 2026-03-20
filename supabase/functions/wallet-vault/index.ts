import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, User } from "npm:@supabase/supabase-js@2.57.4";
import { Wallet } from "npm:ethers@5.7.2";
import { jsonResponse, requireAuthenticatedUser } from "../_shared/auth.ts";
import {
  createWalletVaultPayload,
  decryptWalletPrivateKeyForUser,
  normalizePrivateKey,
  parseWalletVaultPayload,
  WALLET_PASSWORD_MIN_LENGTH,
  WALLET_VAULT_VERSION,
} from "../_shared/walletVault.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, Authorization, x-client-info, X-Client-Info, apikey, Apikey, content-type, Content-Type",
  "Access-Control-Max-Age": "86400",
};

type WalletVaultAction = "status" | "store" | "export";

interface WalletVaultRequest {
  action?: WalletVaultAction;
  privateKey?: string;
  walletAddress?: string;
  passwordOne?: string;
  passwordTwo?: string;
}

function getErrorStatus(error: Error): number {
  const message = error.message.toLowerCase();

  if (
    message.includes("missing") ||
    message.includes("required") ||
    message.includes("invalid") ||
    message.includes("retired") ||
    message.includes("does not match")
  ) {
    return 400;
  }

  return 500;
}

function getSupabaseAdmin() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing Supabase service-role environment variables.");
  }

  return createClient(supabaseUrl, serviceRoleKey);
}

function buildFallbackUsername(user: User): string {
  const rawBase = String(
    user.user_metadata?.username ||
      user.user_metadata?.name ||
      user.email?.split("@")[0] ||
      "user",
  ).trim().toLowerCase();

  const normalizedBase = rawBase
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18) || "user";

  const uniqueSuffix = user.id.replace(/-/g, "").slice(0, 6);
  return `${normalizedBase}_${uniqueSuffix}`;
}

async function ensureUserProfileRow(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  user: User,
): Promise<void> {
  const { data: existingUser, error: existingUserError } = await supabase
    .from("users")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();

  if (existingUserError) {
    console.error("[wallet-vault] Failed to check user profile row", {
      userId: user.id,
      message: existingUserError.message,
      code: existingUserError.code,
    });
    throw new Error(`Failed to check user profile row: ${existingUserError.message}`);
  }

  if (existingUser?.id) {
    return;
  }

  const profileRow = {
    id: user.id,
    email: user.email || `${user.id}@local.invalid`,
    username: buildFallbackUsername(user),
  };

  const { error } = await supabase
    .from("users")
    .insert(profileRow);

  if (error) {
    console.error("[wallet-vault] Failed to ensure user profile row", {
      userId: user.id,
      message: error.message,
      code: error.code,
    });
    throw new Error(`Failed to ensure user profile row: ${error.message}`);
  }
}

async function ensureTradingConfigRow(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
): Promise<void> {
  const { data: existingConfig, error: existingConfigError } = await supabase
    .from("trading_configs")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();

  if (existingConfigError) {
    console.error("[wallet-vault] Failed to check trading config row", {
      userId,
      message: existingConfigError.message,
      code: existingConfigError.code,
    });
    throw new Error(`Failed to check trading config row: ${existingConfigError.message}`);
  }

  if (existingConfig?.id) {
    return;
  }

  const { error } = await supabase
    .from("trading_configs")
    .insert({
      user_id: userId,
      config_data: {
        mode: {
          mode: "dry_run",
          dry_run: true,
          shadow: false,
          canary: false,
          dry_run_initial_balance: 1000,
          current_dry_balance: 1000,
          shadow_initial_balance: 1000,
          current_shadow_balance: 1000,
          canary_constraints: {
            allowed_assets: ["BTC"],
            allowed_market_types: ["15m"],
            allowed_market_ids: [],
            allowed_slugs: [],
            max_concurrent_positions: 1,
            max_total_exposure: 25,
            max_trade_size: 5,
            max_orders_per_minute: 2,
          },
        },
      },
      is_active: false,
      dry_run: true,
      runtime_mode: "dry_run",
    });

  if (error) {
    console.error("[wallet-vault] Failed to ensure trading config row", {
      userId,
      message: error.message,
      code: error.code,
    });
    throw new Error(`Failed to ensure trading config row: ${error.message}`);
  }
}

async function loadSanitizedConfigDataForWalletReset(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from("trading_configs")
    .select("config_data")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load trading config for wallet reset: ${error.message}`);
  }

  const nextConfigData = JSON.parse(JSON.stringify(data?.config_data || {}));
  const credentials = nextConfigData?.credentials;

  if (credentials && typeof credentials === "object") {
    delete credentials.poly_funder;
    delete credentials.poly_api_key;
    delete credentials.poly_api_secret;
    delete credentials.poly_api_passphrase;
    delete credentials.poly_private_key;

    if (Object.keys(credentials).length === 0) {
      delete nextConfigData.credentials;
    }
  }

  return nextConfigData;
}

function validateWalletPair(privateKey: string, walletAddress: string): { privateKey: string; walletAddress: string } {
  const normalizedPrivateKey = normalizePrivateKey(privateKey);
  const wallet = new Wallet(normalizedPrivateKey);

  if (wallet.address.toLowerCase() !== String(walletAddress || "").toLowerCase()) {
    throw new Error("Wallet address does not match the supplied private key.");
  }

  return {
    privateKey: wallet.privateKey,
    walletAddress: wallet.address,
  };
}

async function readWalletRow(supabase: ReturnType<typeof getSupabaseAdmin>, userId: string) {
  const { data, error } = await supabase
    .from("user_wallets")
    .select("wallet_address, encrypted_private_key, created_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load wallet vault: ${error.message}`);
  }

  return data;
}

function getStoredVaultMeta(rawPayload?: string | null): { version: number; createdAt: string | null } | null {
  if (!rawPayload) return null;

  try {
    const payload = parseWalletVaultPayload(rawPayload);
    return {
      version: payload.version,
      createdAt: payload.createdAt || null,
    };
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const requestPath = new URL(req.url).pathname;
    const auth = await requireAuthenticatedUser(req, corsHeaders);
    if (auth.errorResponse) {
      console.warn("[wallet-vault] Authentication failed before action handling", {
        method: req.method,
        path: requestPath,
      });
      return auth.errorResponse;
    }

    let body: WalletVaultRequest = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const action = body.action || "status";
    const userId = auth.user.id;
    const supabase = getSupabaseAdmin();

    console.log("[wallet-vault] Handling request", {
      action,
      method: req.method,
      path: requestPath,
      userId,
    });

    if (action === "status") {
      const wallet = await readWalletRow(supabase, userId);
      const vaultMeta = getStoredVaultMeta(wallet?.encrypted_private_key);
      const isSecureWallet = Boolean(wallet?.wallet_address && vaultMeta?.version === WALLET_VAULT_VERSION);

      return jsonResponse({
        hasWallet: isSecureWallet,
        walletAddress: isSecureWallet ? wallet?.wallet_address : null,
        vaultVersion: isSecureWallet ? vaultMeta?.version : null,
        updatedAt: vaultMeta?.createdAt || wallet?.created_at || null,
      }, corsHeaders);
    }

    if (action === "store") {
      if (!body.privateKey || !body.walletAddress) {
        return jsonResponse({ error: "Missing wallet private key or wallet address." }, corsHeaders, 400);
      }

      if (!body.passwordOne || !body.passwordTwo) {
        return jsonResponse({ error: "Both wallet passwords are required." }, corsHeaders, 400);
      }

      await ensureUserProfileRow(supabase, auth.user!);
      await ensureTradingConfigRow(supabase, userId);

      const normalized = validateWalletPair(body.privateKey, body.walletAddress);
      const payload = await createWalletVaultPayload(
        normalized.privateKey,
        userId,
        normalized.walletAddress,
        body.passwordOne,
        body.passwordTwo,
      );

      const nowIso = new Date().toISOString();
      const sanitizedConfigData = await loadSanitizedConfigDataForWalletReset(supabase, userId);

      const { error: walletError } = await supabase
        .from("user_wallets")
        .upsert({
          user_id: userId,
          wallet_address: normalized.walletAddress,
          encrypted_private_key: payload,
        }, { onConflict: "user_id" });

      if (walletError) {
        console.error("[wallet-vault] Wallet upsert failed", {
          userId,
          message: walletError.message,
          code: walletError.code,
        });
        throw new Error(`Failed to store wallet vault: ${walletError.message}`);
      }

      console.log("[wallet-vault] Wallet vault stored", {
        userId,
        walletAddress: normalized.walletAddress,
      });

      const { error: configError } = await supabase
        .from("trading_configs")
        .update({
          config_data: sanitizedConfigData,
          is_active: false,
          poly_private_key: null,
          poly_funder: null,
          poly_api_key: null,
          poly_api_secret: null,
          poly_api_passphrase: null,
          updated_at: nowIso,
        })
        .eq("user_id", userId);

      if (configError) {
        console.error("[wallet-vault] Trading config reset failed", {
          userId,
          message: configError.message,
          code: configError.code,
        });
        throw new Error(`Failed to reset live config after wallet save: ${configError.message}`);
      }

      const { error: botSessionError } = await supabase
        .from("bot_sessions")
        .update({
          is_active: false,
          stopped_at: nowIso,
        })
        .eq("user_id", userId)
        .eq("is_active", true);

      if (botSessionError) {
        console.error("[wallet-vault] Bot session shutdown failed", {
          userId,
          message: botSessionError.message,
          code: botSessionError.code,
        });
        throw new Error(`Failed to stop active bot sessions: ${botSessionError.message}`);
      }

      await supabase.from("bot_logs").insert({
        user_id: userId,
        log_type: "info",
        message: "Secure wallet vault saved. Live credentials were reset and the bot was stopped until the new wallet is enabled again on Polymarket.",
      });

      return jsonResponse({
        success: true,
        walletAddress: normalized.walletAddress,
        vaultVersion: WALLET_VAULT_VERSION,
        minPasswordLength: WALLET_PASSWORD_MIN_LENGTH,
      }, corsHeaders);
    }

    if (action === "export") {
      if (!body.passwordOne || !body.passwordTwo) {
        return jsonResponse({ error: "Both wallet passwords are required." }, corsHeaders, 400);
      }

      const wallet = await readWalletRow(supabase, userId);
      if (!wallet?.wallet_address || !wallet?.encrypted_private_key) {
        return jsonResponse({ error: "No secure wallet found. Generate a new wallet first." }, corsHeaders, 400);
      }

      const vaultMeta = getStoredVaultMeta(wallet.encrypted_private_key);
      if (!vaultMeta || vaultMeta.version !== WALLET_VAULT_VERSION) {
        return jsonResponse(
          { error: "This wallet uses a retired storage format. Generate a new wallet first." },
          corsHeaders,
          400,
        );
      }

      const privateKey = await decryptWalletPrivateKeyForUser(
        wallet.encrypted_private_key,
        userId,
        wallet.wallet_address,
        body.passwordOne,
        body.passwordTwo,
      );

      await supabase.from("bot_logs").insert({
        user_id: userId,
        log_type: "warning",
        message: "Wallet private key exported after dual-password verification.",
      });

      return jsonResponse({
        success: true,
        privateKey,
        walletAddress: wallet.wallet_address,
      }, corsHeaders);
    }

    return jsonResponse({ error: "Unsupported wallet vault action." }, corsHeaders, 400);
  } catch (error: any) {
    console.error("[wallet-vault] Error:", error);
    return jsonResponse(
      { error: error.message || "Internal server error" },
      corsHeaders,
      getErrorStatus(error as Error),
    );
  }
});
