export const MANAGED_POLYMARKET_PROXY_ENV_KEYS = [
  "POLYMARKET_SHARED_PROXY_URL",
  "POLYMARKET_MANAGED_PROXY_URL",
  "POLYMARKET_PROXY_BASE_URL",
] as const;

export function normalizeManagedProxyUrl(value: unknown): string {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function buildManagedProxyApiBase(proxyBase: string, apiPath: string): string {
  const normalized = normalizeManagedProxyUrl(proxyBase);
  if (!normalized) return "";
  return `${normalized}${apiPath}`;
}

export function getManagedPolymarketProxyBase(): string {
  for (const envKey of MANAGED_POLYMARKET_PROXY_ENV_KEYS) {
    const value = normalizeManagedProxyUrl(Deno.env.get(envKey));
    if (value) {
      return value;
    }
  }

  return "";
}

function resolvePublicApiBase(
  directBase: string,
  explicitProxyUrl: unknown,
  genericProxyBase: unknown,
  fallbackProxyBase: string,
  apiPath: string,
): string {
  const explicit = normalizeManagedProxyUrl(explicitProxyUrl);
  if (explicit) return explicit;

  const genericBase = normalizeManagedProxyUrl(genericProxyBase);
  if (genericBase) {
    return buildManagedProxyApiBase(genericBase, apiPath);
  }

  const fallback = buildManagedProxyApiBase(fallbackProxyBase, apiPath);
  return fallback || directBase;
}

export function resolvePolymarketApiBases(
  executionConfig: any,
  defaults: {
    clobApi: string;
    gammaApi: string;
    dataApi: string;
  },
): {
  managedProxyBase: string;
  clobProxyUrl: string;
  clobApi: string;
  gammaApi: string;
  dataApi: string;
} {
  const managedProxyBase = getManagedPolymarketProxyBase();
  const clobProxyUrl = managedProxyBase || normalizeManagedProxyUrl(executionConfig?.clob_proxy_url);
  const publicProxyBase = managedProxyBase
    || executionConfig?.polymarket_proxy_url
    || executionConfig?.public_api_proxy_url
    || executionConfig?.clob_proxy_url
    || "";

  const gammaApi = managedProxyBase
    ? buildManagedProxyApiBase(managedProxyBase, "/gamma-api")
    : resolvePublicApiBase(
      defaults.gammaApi,
      executionConfig?.gamma_proxy_url,
      publicProxyBase,
      clobProxyUrl,
      "/gamma-api",
    );

  const dataApi = managedProxyBase
    ? buildManagedProxyApiBase(managedProxyBase, "/data-api")
    : resolvePublicApiBase(
      defaults.dataApi,
      executionConfig?.data_proxy_url,
      publicProxyBase,
      clobProxyUrl,
      "/data-api",
    );

  return {
    managedProxyBase,
    clobProxyUrl,
    clobApi: clobProxyUrl || defaults.clobApi,
    gammaApi,
    dataApi,
  };
}
