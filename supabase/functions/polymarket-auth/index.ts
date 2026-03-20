import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { jsonResponse, requireAuthenticatedUser } from "../_shared/auth.ts";
import {
  clearApiCreds,
  deriveAndPersistApiCreds,
  fetchAuthenticatedBalanceSnapshot,
  loadPolymarketAccountContext,
  validateProxyHeaders,
} from "../_shared/polymarket.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function getSupabaseAdmin() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing Supabase service-role environment variables");
  }

  return createClient(supabaseUrl, serviceRoleKey);
}

function getErrorStatus(error: Error): number {
  const message = error.message.toLowerCase();

  if (
    message.includes("no wallet private key") ||
    message.includes("no private key") ||
    message.includes("no wallet") ||
    message.includes("missing")
  ) {
    return 400;
  }

  if (
    message.includes("proxy") ||
    message.includes("trading is enabled") ||
    message.includes("forbidden")
  ) {
    return 400;
  }

  return 500;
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

    let requestBody: { action?: string; user_id?: string } = {};
    try {
      requestBody = await req.json();
    } catch {
      requestBody = {};
    }

    if (requestBody.user_id && requestBody.user_id !== auth.user.id) {
      return jsonResponse({ error: "Forbidden" }, corsHeaders, 403);
    }

    const action = requestBody.action || "derive";
    const userId = auth.user.id;
    const supabase = getSupabaseAdmin();

    if (action === "check") {
      const { data: config } = await supabase
        .from("trading_configs")
        .select("poly_api_key, poly_api_secret, poly_api_passphrase")
        .eq("user_id", userId)
        .maybeSingle();

      return jsonResponse({
        has_credentials: Boolean(
          config?.poly_api_key && config?.poly_api_secret && config?.poly_api_passphrase,
        ),
      }, corsHeaders);
    }

    const context = await loadPolymarketAccountContext(supabase, userId, {
      persistResolvedFunder: true,
    });

    console.log("[polymarket-auth] Resolved trading context", {
      action,
      userId,
      walletAddress: context.wallet.address,
      funderAddress: context.funderAddress,
      tradingEnabled: context.tradingEnabled,
      usesProxyWallet: context.usesProxyWallet,
      manualFunderConfigured: context.manualFunderConfigured,
      discoveredProxyWallet: context.discoveredProxyWallet,
      signatureType: context.signatureType,
    });

    if (context.clobProxyUrl) {
      const proxyCheck = await validateProxyHeaders(context.clobProxyUrl);
      if (!proxyCheck.ok) {
        return jsonResponse(
          { error: proxyCheck.error || "Proxy validation failed" },
          corsHeaders,
          400,
        );
      }
    }

    if (action === "balance") {
      const snapshot = await fetchAuthenticatedBalanceSnapshot(supabase, userId, context);
      return jsonResponse(snapshot, corsHeaders);
    }

    if (!context.tradingEnabled) {
      await clearApiCreds(supabase, userId);
      return jsonResponse(
        {
          error: "Trading is not enabled for this wallet on Polymarket yet. Import the generated wallet into Polymarket, open Settings, click Enable Trading, then try Fetch Trading Access again.",
        },
        corsHeaders,
        400,
      );
    }

    const creds = await deriveAndPersistApiCreds(supabase, userId, context);

    return jsonResponse({
      success: true,
      message: context.manualFunderMismatch && context.discoveredProxyWallet
        ? `Credentials derived and stored. The saved manual funder did not match the discovered Polymarket proxy wallet, so the discovered wallet ${context.discoveredProxyWallet} is now being used.`
        : "Credentials derived and stored",
      walletAddress: context.wallet.address,
      funderAddress: context.funderAddress,
      signatureType: context.signatureType,
      apiKey: creds.key,
    }, corsHeaders);
  } catch (error: any) {
    console.error("[polymarket-auth] Error:", error);
    return jsonResponse(
      { error: error.message || "Internal server error" },
      corsHeaders,
      getErrorStatus(error as Error),
    );
  }
});
