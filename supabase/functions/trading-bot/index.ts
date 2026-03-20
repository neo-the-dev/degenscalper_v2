import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { jsonResponse, requireAuthenticatedUser } from "../_shared/auth.ts";
import {
  fetchAuthenticatedBalanceSnapshot,
  loadOrCreateApiCreds,
  loadPolymarketAccountContext,
  validateProxyHeaders,
} from "../_shared/polymarket.ts";
import {
  buildModeConfigPatch,
  createRuntimeLockKey,
  createRuntimeNamespace,
  createRuntimeStatusKey,
  getRuntimeModeLabel,
  normalizeRuntimeModeConfig,
  resolveRuntimeMode,
  type RuntimeMode,
} from "../_shared/runtimeMode.ts";
import { assertRuntimeModeAccess, canAccessProtectedRuntimeModes, isProtectedRuntimeMode } from "../_shared/runtimeModeAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function hasBuilderCreds(): boolean {
  const key = Deno.env.get("POLYMARKET_BUILDER_API_KEY") || Deno.env.get("BUILDER_API_KEY") || "";
  const secret = Deno.env.get("POLYMARKET_BUILDER_SECRET") || Deno.env.get("BUILDER_SECRET") || "";
  const passphrase = Deno.env.get("POLYMARKET_BUILDER_PASSPHRASE")
    || Deno.env.get("BUILDER_PASSPHRASE")
    || Deno.env.get("BUILDER_PASS_PHRASE")
    || "";

  return Boolean(key && secret && passphrase);
}

async function triggerInternalWorkerNow(
  functionName: 'live-market-worker' | 'trading-worker',
  supabaseUrl: string,
  authorizationHeader: string,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${supabaseUrl}/functions/v1/${functionName}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': authorizationHeader,
      'apikey': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`${functionName} returned ${response.status}: ${errorText}`);
  }
}

interface TradingBotRequest {
  action: 'start' | 'stop' | 'status';
  userId?: string;
  runtime_mode?: RuntimeMode | string;
  runtimeMode?: RuntimeMode | string;
}

const activeBots = new Map<string, { intervalId: number; isRunning: boolean }>();

interface RuntimeModeSchemaSupport {
  supported: boolean;
  detail: string | null;
}

function isRuntimeModeSchemaError(error: any): boolean {
  const combined = [
    error?.message,
    error?.details,
    error?.hint,
  ].filter(Boolean).join(" ");

  return /Could not find the '.*' column/i.test(combined)
    || /schema cache/i.test(combined)
    || /PGRST/i.test(combined);
}

function getRuntimeModeSchemaFailureMessage(detail?: string | null): string {
  const scope = detail ? `${detail} is missing from the hosted schema cache.` : "The runtime-mode schema rollout is incomplete.";
  return `${scope} Apply supabase/migrations/20260315213000_add_runtime_mode_isolation.sql to the linked project, then refresh the PostgREST schema cache before using shadow or canary mode.`;
}

async function detectRuntimeModeSchemaSupport(supabase: ReturnType<typeof createClient>): Promise<RuntimeModeSchemaSupport> {
  const probes = [
    { table: "trading_configs", select: "id, runtime_mode", detail: "trading_configs.runtime_mode" },
    { table: "bot_sessions", select: "id, runtime_mode, runtime_namespace, shadow_skip_count, canary_rejection_count", detail: "bot_sessions runtime isolation columns" },
    { table: "bot_logs", select: "id, runtime_mode", detail: "bot_logs.runtime_mode" },
  ];

  for (const probe of probes) {
    const { error } = await supabase.from(probe.table).select(probe.select).limit(1);
    if (error && isRuntimeModeSchemaError(error)) {
      return { supported: false, detail: probe.detail };
    }
  }

  return { supported: true, detail: null };
}

function normalizeRequestedRuntimeMode(value: unknown): RuntimeMode | null {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;

  switch (normalized) {
    case 'dry':
    case 'dryrun':
    case 'dry_run':
    case 'paper':
    case 'simulation':
      return 'dry_run';
    case 'shadow':
      return 'shadow';
    case 'canary':
      return 'canary';
    case 'live':
    case 'production':
      return 'live';
    default:
      throw new Error(`Unsupported runtime mode override: ${String(value)}`);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authorizationHeader = req.headers.get("Authorization");
    const requestApiKey = req.headers.get("apikey") || req.headers.get("Apikey") || "";

    const auth = await requireAuthenticatedUser(req, corsHeaders);
    if (auth.errorResponse) {
      console.warn("[trading-bot] Authentication failed before action handling");
      return auth.errorResponse;
    }

    const user = auth.user!;

    console.log('✅ User authenticated:', user.id);

    // Create admin client for database operations
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let requestBody: TradingBotRequest = { action: 'status' };
    try {
      requestBody = await req.json() as TradingBotRequest;
    } catch {
      requestBody = { action: 'status' };
    }

    const action = requestBody.action;
    const requestedModeOverride = normalizeRequestedRuntimeMode(
      requestBody.runtime_mode ?? requestBody.runtimeMode,
    );
    const runtimeSchemaSupport = await detectRuntimeModeSchemaSupport(supabase);

    if (action === 'start') {
      const { data: config, error: configError } = await supabase
        .from('trading_configs')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (configError) {
        console.error('Config fetch error:', configError);
        throw new Error(`Failed to fetch config: ${configError.message}`);
      }

      if (!config) {
        throw new Error("No trading config found. Please save a configuration first.");
      }

      if (!config.config_data || Object.keys(config.config_data).length === 0) {
        throw new Error("Trading config is empty. Please upload and save a configuration.");
      }

      const effectiveConfigData = requestedModeOverride
        ? {
            ...(config.config_data || {}),
            mode: buildModeConfigPatch(
              requestedModeOverride,
              config.config_data?.mode || {},
            ),
          }
        : (config.config_data || {});

      const resolvedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...effectiveConfigData,
        dry_run: requestedModeOverride ? requestedModeOverride === 'dry_run' : config.dry_run,
        runtime_mode: requestedModeOverride ?? config.runtime_mode,
      }, requestedModeOverride ?? null), user.id);
      assertRuntimeModeAccess(resolvedMode.kind, {
        email: user.email,
        username: user.user_metadata?.username || user.user_metadata?.name || null,
      });
      const modeLabel = getRuntimeModeLabel(resolvedMode.kind).toUpperCase();

      if (!runtimeSchemaSupport.supported && (resolvedMode.isShadow || resolvedMode.isCanary)) {
        throw new Error(getRuntimeModeSchemaFailureMessage(runtimeSchemaSupport.detail));
      }

      let liveContext: Awaited<ReturnType<typeof loadPolymarketAccountContext>> | null = null;

      if (resolvedMode.isLive || resolvedMode.isCanary) {
        liveContext = await loadPolymarketAccountContext(supabase, user.id, {
          persistResolvedFunder: true,
        });

        if (liveContext.usesProxyWallet && !hasBuilderCreds()) {
          throw new Error(
            "Missing Polymarket builder credentials on the server. Proxy-wallet live fee transfers require POLYMARKET_BUILDER_API_KEY, POLYMARKET_BUILDER_SECRET, and POLYMARKET_BUILDER_PASSPHRASE.",
          );
        }

        if (liveContext.clobProxyUrl) {
          const proxyCheck = await validateProxyHeaders(liveContext.clobProxyUrl);
          if (!proxyCheck.ok) {
            throw new Error(proxyCheck.error || "Polymarket proxy validation failed.");
          }
        }

        await loadOrCreateApiCreds(supabase, user.id, liveContext);
      }

      // Extract enabled assets and market types from config
      let assetsArray: string[] = [];
      let marketTypesArray: string[] = [];

      // Try market_types structure first (JSON config format)
      if (config.config_data?.trading?.market_types) {
        const mt = effectiveConfigData?.trading?.market_types;

        if (mt.enabled_assets && Array.isArray(mt.enabled_assets)) {
          assetsArray = mt.enabled_assets.map((a: string) => a.toUpperCase());
        }

        if (mt.enabled_types && Array.isArray(mt.enabled_types)) {
          marketTypesArray = mt.enabled_types.map((t: string) => t.toUpperCase());
        }
      }

      // Fallback to analysis.assets if market_types doesn't have assets
      if (assetsArray.length === 0 && effectiveConfigData?.analysis?.assets) {
        assetsArray = effectiveConfigData.analysis.assets.map((a: string) => a.toUpperCase());
      }

      // Fallback to buy_triggers structure (TOML config format)
      if (assetsArray.length === 0 || marketTypesArray.length === 0) {
        if (effectiveConfigData?.trading?.buy_triggers && Array.isArray(effectiveConfigData.trading.buy_triggers)) {
          const enabledAssets: Set<string> = new Set();
          const enabledMarketTypes: Set<string> = new Set();

          for (const trigger of effectiveConfigData.trading.buy_triggers) {
            if (trigger.assets && Array.isArray(trigger.assets)) {
              trigger.assets.forEach((asset: string) => enabledAssets.add(asset.toUpperCase()));
            }

            if (trigger.market_types && Array.isArray(trigger.market_types)) {
              trigger.market_types.forEach((type: string) => enabledMarketTypes.add(type.toUpperCase()));
            }
          }

          if (assetsArray.length === 0) assetsArray = Array.from(enabledAssets);
          if (marketTypesArray.length === 0) marketTypesArray = Array.from(enabledMarketTypes);
        }
      }

      console.log('📋 Creating bot session with:', { enabledAssets: assetsArray, enabledMarketTypes: marketTypesArray });

      const startedAtIso = new Date().toISOString();
      let startingBalance: number | null = null;

      if (resolvedMode.isDryRun || resolvedMode.isShadow) {
        const availableBalance = Number(
          resolvedMode.isShadow
            ? (
              config.config_data?.mode?.current_shadow_balance
              ?? config.config_data?.mode?.shadow_initial_balance
              ?? 1000
            )
            : (
              config.config_data?.mode?.current_dry_balance
              ?? config.config_data?.mode?.dry_run_initial_balance
              ?? 1000
            ),
        );
        const safeAvailableBalance = Number.isFinite(availableBalance) ? availableBalance : 1000;

        const { data: activePaperPositions } = await supabase
          .from('positions')
          .select('*')
          .eq('user_id', user.id)
          .eq('is_active', true);

        const matchingPositions = (activePaperPositions || []).filter((position: any) => {
          const positionMode = position.runtime_mode || (position.is_dry_run ? 'dry_run' : 'live');
          return positionMode === resolvedMode.kind;
        });

        const openPositionValue = matchingPositions.reduce((sum: number, position: any) => {
          const priceInCents = Number(position.current_price ?? position.entry_price ?? 0);
          const quantity = Number(position.quantity ?? 0);
          if (!Number.isFinite(priceInCents) || !Number.isFinite(quantity)) {
            return sum;
          }
          return sum + ((priceInCents / 100) * quantity);
        }, 0);

        startingBalance = safeAvailableBalance + openPositionValue;
      } else if (liveContext) {
        try {
          const balanceSnapshot = await fetchAuthenticatedBalanceSnapshot(supabase, user.id, liveContext);
          startingBalance = balanceSnapshot.totalBalance;
        } catch (balanceError: any) {
          console.warn('[trading-bot] Failed to capture live start balance:', balanceError?.message || balanceError);
        }
      }

      const sessionConfigSnapshot = {
        ...effectiveConfigData,
        mode: buildModeConfigPatch(resolvedMode.kind, effectiveConfigData?.mode || {}),
        runtime_meta: {
          ...(effectiveConfigData?.runtime_meta || {}),
          started_at: startedAtIso,
          is_dry_run: resolvedMode.isDryRun,
          runtime_mode: resolvedMode.kind,
          runtime_label: resolvedMode.label,
          runtime_namespace: resolvedMode.persistenceNamespace,
          runtime_status_key: resolvedMode.statusKey,
          runtime_lock_key: resolvedMode.lockKey,
          starting_balance: startingBalance,
        },
      };

      // Replace any existing session for the same runtime mode, but keep other modes isolated.
      let deactivateQuery = supabase
        .from('bot_sessions')
        .update({
          is_active: false,
          stopped_at: new Date().toISOString()
        })
        .eq('user_id', user.id)
        .eq('is_active', true);

      if (runtimeSchemaSupport.supported) {
        deactivateQuery = deactivateQuery.eq('runtime_mode', resolvedMode.kind);
      }

      const { error: deactivateError } = await deactivateQuery;

      if (deactivateError) {
        console.error('Deactivate error:', deactivateError);
      }

      // Create new bot session
      const { data: session, error: sessionError } = await supabase
        .from('bot_sessions')
        .insert({
          user_id: user.id,
          is_active: true,
          started_at: startedAtIso,
          ...(runtimeSchemaSupport.supported ? {
            runtime_mode: resolvedMode.kind,
            runtime_namespace: resolvedMode.persistenceNamespace,
          } : {}),
          config_snapshot: sessionConfigSnapshot,
          enabled_assets: assetsArray,
          enabled_market_types: marketTypesArray
        })
        .select()
        .single();

      if (sessionError) {
        console.error('Session creation error:', sessionError);
        throw new Error(`Failed to create bot session: ${sessionError.message}`);
      }

      console.log('✅ Bot session created:', session.id);

      // Update trading config to active
      const { error: updateError } = await supabase
        .from('trading_configs')
        .update({
          is_active: true,
          dry_run: resolvedMode.isDryRun,
          ...(runtimeSchemaSupport.supported ? { runtime_mode: resolvedMode.kind } : {}),
          config_data: sessionConfigSnapshot,
        })
        .eq('user_id', user.id);

      if (updateError) {
        console.error('Config update error:', updateError);
      }

      // Log bot start
      const { error: logError } = await supabase.from('bot_logs').insert({
        user_id: user.id,
        log_type: 'info',
        ...(runtimeSchemaSupport.supported ? { runtime_mode: resolvedMode.kind } : {}),
        message: `[${modeLabel}] Trading bot started (server-side)`,
      });

      if (logError) {
        console.error('Log insert error:', logError);
      }

      try {
        if (!authorizationHeader) {
          throw new Error('Missing user authorization header for immediate worker trigger.');
        }
        if (!requestApiKey) {
          throw new Error('Missing apikey header for immediate worker trigger.');
        }

        await triggerInternalWorkerNow('live-market-worker', supabaseUrl, authorizationHeader, requestApiKey, {
          user_id: user.id,
        });

        await triggerInternalWorkerNow('trading-worker', supabaseUrl, authorizationHeader, requestApiKey, {
          action: 'process-user',
          user_id: user.id,
        });
      } catch (workerTriggerError: any) {
        console.warn('[trading-bot] Immediate worker trigger failed:', workerTriggerError?.message || workerTriggerError);
        await supabase.from('bot_logs').insert({
          user_id: user.id,
          log_type: 'warning',
          ...(runtimeSchemaSupport.supported ? { runtime_mode: resolvedMode.kind } : {}),
          message: `[${modeLabel}] Immediate worker trigger failed: ${workerTriggerError?.message || workerTriggerError}`,
        });
      }

      // Check if AI historical analysis needs to be run
      // Only trigger if no analysis exists or data is stale (> 1 hour old)
      const shouldTriggerAnalysis = await checkAndTriggerHistoricalAnalysis(
        supabase,
        user.id,
        assetsArray,
        authorizationHeader,
      );

      return new Response(
        JSON.stringify({
          success: true,
          message: `${resolvedMode.label} bot started`,
          session_id: session.id,
          runtime_mode: resolvedMode.kind,
          runtime_label: resolvedMode.label,
          runtime_namespace: resolvedMode.persistenceNamespace,
          runtime_status_key: resolvedMode.statusKey,
          runtime_lock_key: resolvedMode.lockKey,
          enabled_assets: assetsArray,
          enabled_market_types: marketTypesArray,
          analysis_triggered: shouldTriggerAnalysis
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === 'stop') {
      let stopQuery = supabase
        .from('bot_sessions')
        .update({
          is_active: false,
          stopped_at: new Date().toISOString()
        })
        .eq('user_id', user.id)
        .eq('is_active', true);

      if (requestedModeOverride && runtimeSchemaSupport.supported) {
        stopQuery = stopQuery.eq('runtime_mode', requestedModeOverride);
      }

      const { data: stoppedSessions, error: sessionError } = await stopQuery.select('*');

      if (sessionError) {
        console.error('Session deactivation error:', sessionError);
      }

      const { data: remainingActiveSessions } = await supabase
        .from('bot_sessions')
        .select('*')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .order('started_at', { ascending: false });

      const nextActiveMode = remainingActiveSessions?.[0]?.runtime_mode
        || remainingActiveSessions?.[0]?.config_snapshot?.runtime_meta?.runtime_mode
        || requestedModeOverride
        || 'dry_run';

      const { error: updateError } = await supabase
        .from('trading_configs')
        .update({
          is_active: (remainingActiveSessions?.length || 0) > 0,
          ...(runtimeSchemaSupport.supported ? { runtime_mode: nextActiveMode } : {}),
        })
        .eq('user_id', user.id);

      if (updateError) {
        console.error('Config update error:', updateError);
        throw new Error(`Failed to deactivate bot: ${updateError.message}`);
      }

      const stopMode = requestedModeOverride
        || stoppedSessions?.[0]?.runtime_mode
        || stoppedSessions?.[0]?.config_snapshot?.runtime_meta?.runtime_mode
        || nextActiveMode;

      // Log bot stop
      const { error: logError } = await supabase.from('bot_logs').insert({
        user_id: user.id,
        ...(runtimeSchemaSupport.supported ? { runtime_mode: stopMode } : {}),
        log_type: 'info',
        message: `[${getRuntimeModeLabel(stopMode).toUpperCase()}] Trading bot stopped`,
      });

      if (logError) {
        console.error('Log insert error:', logError);
      }

      console.log('✅ Bot stopped and sessions deactivated');

      return new Response(
        JSON.stringify({
          success: true,
          message: requestedModeOverride ? `${getRuntimeModeLabel(requestedModeOverride)} bot stopped` : 'Bot stopped',
          stopped_sessions: stoppedSessions?.length || 0,
          runtime_mode: stopMode,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === 'status') {
      let query = supabase
        .from('bot_sessions')
        .select('*')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .order('started_at', { ascending: false })
        .limit(runtimeSchemaSupport.supported ? 1 : 20);

      if (requestedModeOverride && runtimeSchemaSupport.supported) {
        query = query.eq('runtime_mode', requestedModeOverride);
      }

      const { data: activeSessions } = await query;
      const visibleSessions = (activeSessions || []).filter((session: any) => {
        const sessionMode = (session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || null) as RuntimeMode | null;
        if (!isProtectedRuntimeMode(sessionMode)) {
          return true;
        }
        return canAccessProtectedRuntimeModes({
          email: user.email,
          username: user.user_metadata?.username || user.user_metadata?.name || null,
        });
      });
      const activeSession = visibleSessions.find((session: any) => {
        if (!requestedModeOverride) return true;
        const sessionMode = session.runtime_mode || session.config_snapshot?.runtime_meta?.runtime_mode || null;
        return sessionMode === requestedModeOverride;
      }) || null;

      return new Response(
        JSON.stringify({
          isActive: Boolean(activeSession),
          active_session_id: activeSession?.id || null,
          runtime_mode: activeSession?.runtime_mode || activeSession?.config_snapshot?.runtime_meta?.runtime_mode || requestedModeOverride || null,
          runtime_label: activeSession?.runtime_mode || activeSession?.config_snapshot?.runtime_meta?.runtime_mode
            ? getRuntimeModeLabel((activeSession?.runtime_mode || activeSession?.config_snapshot?.runtime_meta?.runtime_mode) as RuntimeMode)
            : requestedModeOverride
              ? getRuntimeModeLabel(requestedModeOverride)
              : null,
          runtime_namespace: activeSession?.runtime_namespace
            || activeSession?.config_snapshot?.runtime_meta?.runtime_namespace
            || (requestedModeOverride ? createRuntimeNamespace(user.id, requestedModeOverride) : null),
          runtime_status_key: activeSession?.config_snapshot?.runtime_meta?.runtime_status_key
            || (requestedModeOverride ? createRuntimeStatusKey(user.id, requestedModeOverride) : null),
          runtime_lock_key: activeSession?.config_snapshot?.runtime_meta?.runtime_lock_key
            || (requestedModeOverride ? createRuntimeLockKey(user.id, requestedModeOverride) : null),
          shadow_skip_count: Number(activeSession?.shadow_skip_count || 0),
          canary_rejection_count: Number(activeSession?.canary_rejection_count || 0),
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    throw new Error("Invalid action");
  } catch (error: any) {
    console.error("Error:", error);
    return jsonResponse(
      { error: error.message || "Internal server error" },
      corsHeaders,
      error.message === "Unauthorized" ? 401 : 500,
    );
  }
});

async function checkAndTriggerHistoricalAnalysis(
  supabase: any,
  userId: string,
  assets: string[],
  authorizationHeader?: string | null,
): Promise<boolean> {
  const TIMEFRAMES = ['15m', '1h', '4h', '1d'];
  const ONE_HOUR_MS = 60 * 60 * 1000;

  try {
    let needsAnalysis = false;

    for (const asset of assets) {
      for (const timeframe of TIMEFRAMES) {
        const { data: cache } = await supabase
          .from('ai_analysis_cache')
          .select('created_at, candles_analyzed')
          .eq('asset', asset.toUpperCase())
          .eq('timeframe', timeframe)
          .eq('analysis_type', 'full_180d')
          .maybeSingle();

        if (!cache) {
          needsAnalysis = true;
          break;
        }

        const cacheAge = Date.now() - new Date(cache.created_at).getTime();
        if (cacheAge > ONE_HOUR_MS) {
          needsAnalysis = true;
          break;
        }
      }
      if (needsAnalysis) break;
    }

    if (needsAnalysis) {
      console.log("[trading-bot] Triggering historical data analysis", { userId });

      await supabase.from('bot_logs').insert({
        user_id: userId,
        log_type: 'info',
        message: 'Triggering AI historical data analysis (180 days, all timeframes)...'
      });

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

      if (!authorizationHeader) {
        console.warn("[trading-bot] Skipping historical analyzer trigger because the authorization header is missing", {
          userId,
        });
        return false;
      }

      fetch(`${supabaseUrl}/functions/v1/historical-data-analyzer`, {
        method: 'POST',
        headers: {
          'Authorization': authorizationHeader,
          'apikey': anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userId,
          incrementalOnly: true
        }),
      }).catch(err => {
        console.error('Failed to trigger historical analyzer:', err);
      });

      return true;
    }

    return false;
  } catch (error) {
    console.error('Error checking historical analysis:', error);
    return false;
  }
}
