const LEGACY_PROXY_FIELDS = [
  'clob_proxy_url',
  'gamma_proxy_url',
  'data_proxy_url',
  'polymarket_proxy_url',
  'public_api_proxy_url',
] as const;

export type LegacyPolymarketProxyField = typeof LEGACY_PROXY_FIELDS[number];

export function stripLegacyPolymarketProxyFields(config: any): {
  config: any;
  removedFields: LegacyPolymarketProxyField[];
} {
  const cloned = JSON.parse(JSON.stringify(config || {}));
  const execution = cloned?.execution;
  const removedFields: LegacyPolymarketProxyField[] = [];

  if (!execution || typeof execution !== 'object' || Array.isArray(execution)) {
    return { config: cloned, removedFields };
  }

  for (const field of LEGACY_PROXY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(execution, field)) {
      removedFields.push(field);
      delete execution[field];
    }
  }

  return { config: cloned, removedFields };
}

export function getLegacyPolymarketProxyWarning(
  removedFields: readonly LegacyPolymarketProxyField[],
): string {
  if (!removedFields.length) {
    return '';
  }

  return `Deprecated per-user Polymarket proxy fields were removed (${removedFields.join(', ')}). Connectivity now uses the operator-managed shared gateway.`;
}
