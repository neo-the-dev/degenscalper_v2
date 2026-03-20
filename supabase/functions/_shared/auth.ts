import { createClient, User } from "npm:@supabase/supabase-js@2.57.4";

export async function requireAuthenticatedUser(
  req: Request,
  corsHeaders: Record<string, string>,
): Promise<{ user: User | null; errorResponse: Response | null }> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const requestPath = safeRequestPath(req);

  if (!supabaseUrl || !supabaseAnonKey) {
    console.error("[auth] Missing Supabase auth configuration", {
      path: requestPath,
      hasUrl: Boolean(supabaseUrl),
      hasAnonKey: Boolean(supabaseAnonKey),
    });
    return {
      user: null,
      errorResponse: jsonResponse(
        { error: "Missing Supabase auth configuration" },
        corsHeaders,
        500,
      ),
    };
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    console.warn("[auth] Missing bearer authorization header", {
      path: requestPath,
      hasAuthorizationHeader: Boolean(authHeader),
      hasApiKeyHeader: Boolean(req.headers.get("apikey")),
    });
    return {
      user: null,
      errorResponse: jsonResponse(
        { error: "Missing authorization header" },
        corsHeaders,
        401,
      ),
    };
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    console.warn("[auth] Empty bearer token", { path: requestPath });
    return {
      user: null,
      errorResponse: jsonResponse(
        { error: "Missing access token" },
        corsHeaders,
        401,
      ),
    };
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: authHeader,
      },
    },
  });
  const { data: { user }, error } = await authClient.auth.getUser();

  if (error || !user) {
    console.error("[auth] User verification failed", {
      path: requestPath,
      error: error?.message || null,
      status: getErrorStatus(error),
      hasUser: Boolean(user),
    });
    return {
      user: null,
      errorResponse: jsonResponse(
        { error: "Unauthorized", details: error?.message || "Invalid or expired token" },
        corsHeaders,
        401,
      ),
    };
  }

  console.log("[auth] User verified", {
    path: requestPath,
    userId: user.id,
  });

  return { user, errorResponse: null };
}

function safeRequestPath(req: Request): string {
  try {
    return new URL(req.url).pathname;
  } catch {
    return req.url;
  }
}

function getErrorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function getServiceRoleClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    return null;
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function readSchedulerToken(req: Request, providedToken = ""): { token: string; source: string | null } {
  const headerToken = String(req.headers.get("X-Bot-Scheduler-Token") || "").trim();
  if (headerToken) {
    return { token: headerToken, source: "X-Bot-Scheduler-Token" };
  }

  const explicitToken = String(providedToken || "").trim();
  if (explicitToken) {
    return { token: explicitToken, source: "request payload" };
  }

  const authHeader = String(req.headers.get("Authorization") || "");
  if (authHeader.startsWith("Bearer ")) {
    const bearerToken = authHeader.slice("Bearer ".length).trim();
    if (bearerToken) {
      return { token: bearerToken, source: "Authorization bearer token" };
    }
  }

  return { token: "", source: null };
}

export async function requireInternalScheduler(
  req: Request,
  corsHeaders: Record<string, string>,
  providedToken = "",
): Promise<{ errorResponse: Response | null }> {
  const requestPath = safeRequestPath(req);
  const { token, source } = readSchedulerToken(req, providedToken);

  if (!token) {
    console.warn("[auth] Missing scheduler token", {
      path: requestPath,
      hasSchedulerHeader: Boolean(req.headers.get("X-Bot-Scheduler-Token")),
      hasAuthorizationHeader: Boolean(req.headers.get("Authorization")),
    });
    return {
      errorResponse: jsonResponse(
        { error: "Unauthorized", details: "Missing scheduler token" },
        corsHeaders,
        401,
      ),
    };
  }

  const serviceRoleClient = getServiceRoleClient();
  if (!serviceRoleClient) {
    console.error("[auth] Missing service-role configuration for scheduler auth", {
      path: requestPath,
    });
    return {
      errorResponse: jsonResponse(
        { error: "Missing Supabase service-role configuration" },
        corsHeaders,
        500,
      ),
    };
  }

  const { data, error } = await serviceRoleClient
    .from("internal_runtime_settings")
    .select("value")
    .eq("key", "bot_scheduler_token")
    .maybeSingle();

  if (error) {
    console.error("[auth] Failed to read scheduler token", {
      path: requestPath,
      error: error.message,
      code: error.code,
    });
    return {
      errorResponse: jsonResponse(
        { error: "Scheduler token lookup failed" },
        corsHeaders,
        500,
      ),
    };
  }

  const expectedToken = String(data?.value || "").trim();
  if (!expectedToken) {
    console.error("[auth] Scheduler token is missing from internal runtime settings", {
      path: requestPath,
    });
    return {
      errorResponse: jsonResponse(
        { error: "Scheduler token is not configured" },
        corsHeaders,
        500,
      ),
    };
  }

  if (token !== expectedToken) {
    console.warn("[auth] Invalid scheduler token", {
      path: requestPath,
      source,
    });
    return {
      errorResponse: jsonResponse(
        { error: "Unauthorized", details: "Invalid scheduler token" },
        corsHeaders,
        401,
      ),
    };
  }

  console.log("[auth] Internal scheduler verified", {
    path: requestPath,
    source,
  });

  return { errorResponse: null };
}

export function jsonResponse(
  body: unknown,
  corsHeaders: Record<string, string>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}
