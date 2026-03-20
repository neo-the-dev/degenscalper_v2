import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

const SESSION_REFRESH_WINDOW_SECONDS = 60;
export const AUTH_NOT_AUTHENTICATED_MESSAGE = 'Not authenticated';
export const AUTH_SESSION_EXPIRED_MESSAGE = 'Your session expired. Please log in again.';
export const AUTH_RATE_LIMIT_MESSAGE = 'Too many authentication requests. Please wait a minute and try again.';

type QueryValue = string | number | boolean | null | undefined;
type ResponseMode = 'json' | 'text' | 'none';

let inFlightRefresh: Promise<Session> | null = null;

export interface CallAuthenticatedEdgeFunctionOptions {
  functionName: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, QueryValue>;
  body?: unknown;
  headers?: HeadersInit;
  parseAs?: ResponseMode;
  throwOnError?: boolean;
}

export interface AuthenticatedEdgeFunctionResult<T> {
  data: T;
  response: Response;
  text: string;
}

function isSessionExpiringSoon(session: Session): boolean {
  if (!session.expires_at) {
    return false;
  }

  const nowInSeconds = Math.floor(Date.now() / 1000);
  return session.expires_at - nowInSeconds <= SESSION_REFRESH_WINDOW_SECONDS;
}

function getErrorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
}

function getErrorMessageText(error: unknown): string {
  return String((error as { message?: unknown } | null)?.message || error || '').trim();
}

export function describeAuthError(error: unknown, fallback = AUTH_SESSION_EXPIRED_MESSAGE): string {
  const status = getErrorStatus(error);
  const message = getErrorMessageText(error).toLowerCase();

  if (status === 429 || message.includes('rate limit')) {
    return AUTH_RATE_LIMIT_MESSAGE;
  }

  if (
    message.includes('jwt') ||
    message.includes('session') ||
    message.includes('refresh token') ||
    message.includes('invalid token') ||
    message.includes('unauthorized') ||
    message.includes('not authenticated')
  ) {
    return AUTH_SESSION_EXPIRED_MESSAGE;
  }

  return getErrorMessageText(error) || fallback;
}

export function isAuthenticationError(error: unknown): boolean {
  const message = describeAuthError(error, '').toLowerCase();
  return (
    message === AUTH_NOT_AUTHENTICATED_MESSAGE.toLowerCase() ||
    message === AUTH_SESSION_EXPIRED_MESSAGE.toLowerCase() ||
    message === AUTH_RATE_LIMIT_MESSAGE.toLowerCase()
  );
}

export async function clearLocalSupabaseSession(): Promise<void> {
  try {
    await supabase.auth.signOut({ scope: 'local' });
  } catch {
    // Ignore local sign-out cleanup failures.
  }
}

async function refreshAuthenticatedSession(session: Session): Promise<Session> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    if (!session.refresh_token) {
      await clearLocalSupabaseSession();
      throw new Error(AUTH_SESSION_EXPIRED_MESSAGE);
    }

    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: session.refresh_token,
    });

    if (!error && data.session?.access_token) {
      return data.session;
    }

    await clearLocalSupabaseSession();
    throw new Error(describeAuthError(error, AUTH_SESSION_EXPIRED_MESSAGE));
  })();

  try {
    return await inFlightRefresh;
  } finally {
    inFlightRefresh = null;
  }
}

async function getAuthenticatedSession(forceRefresh = false): Promise<Session> {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    await clearLocalSupabaseSession();
    throw new Error(describeAuthError(error, AUTH_SESSION_EXPIRED_MESSAGE));
  }

  const session = data.session;

  if (!session?.access_token) {
    throw new Error(AUTH_NOT_AUTHENTICATED_MESSAGE);
  }

  if (forceRefresh || isSessionExpiringSoon(session)) {
    return refreshAuthenticatedSession(session);
  }

  return session;
}

function buildFunctionUrl(
  functionName: string,
  query?: Record<string, QueryValue>,
): string {
  const url = new URL(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${functionName}`);

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) {
      continue;
    }

    url.searchParams.set(key, String(value));
  }

  return url.toString();
}

function prepareRequestBody(
  body: unknown,
  headers: Headers,
  method: string,
): BodyInit | undefined {
  if (body === undefined || body === null || method === 'GET') {
    return undefined;
  }

  if (
    typeof body === 'string' ||
    body instanceof Blob ||
    body instanceof FormData ||
    body instanceof URLSearchParams
  ) {
    return body;
  }

  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return JSON.stringify(body);
}

function getErrorMessage<T>(
  response: Response,
  data: T,
  text: string,
): string {
  if (response.status === 401) {
    return AUTH_SESSION_EXPIRED_MESSAGE;
  }

  if (response.status === 429) {
    return AUTH_RATE_LIMIT_MESSAGE;
  }

  if (data && typeof data === 'object') {
    const objectData = data as Record<string, unknown>;
    const message = objectData.error || objectData.message || objectData.code;
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  }

  if (typeof data === 'string' && data.trim()) {
    return data.trim();
  }

  if (text.trim()) {
    return text.trim();
  }

  return `Supabase function request failed (${response.status})`;
}

async function parseResponseBody<T>(
  response: Response,
  parseAs: ResponseMode,
): Promise<{ data: T; text: string }> {
  if (parseAs === 'none') {
    return { data: undefined as T, text: '' };
  }

  const text = await response.text();

  if (parseAs === 'text') {
    return { data: text as T, text };
  }

  if (!text) {
    return { data: {} as T, text: '' };
  }

  try {
    return { data: JSON.parse(text) as T, text };
  } catch {
    throw new Error(text);
  }
}

export async function callAuthenticatedEdgeFunctionRaw<T>(
  options: CallAuthenticatedEdgeFunctionOptions,
  forceRefresh = false,
): Promise<AuthenticatedEdgeFunctionResult<T>> {
  const {
    functionName,
    method = 'POST',
    query,
    body,
    headers,
    parseAs = 'json',
    throwOnError = true,
  } = options;

  const session = await getAuthenticatedSession(forceRefresh);
  const requestHeaders = new Headers(headers);
  requestHeaders.set('Authorization', `Bearer ${session.access_token}`);
  requestHeaders.set('apikey', import.meta.env.VITE_SUPABASE_ANON_KEY);

  const requestBody = prepareRequestBody(body, requestHeaders, method);

  let response: Response;
  try {
    response = await fetch(buildFunctionUrl(functionName, query), {
      method,
      headers: requestHeaders,
      body: requestBody,
    });
  } catch (error: any) {
    const message = String(error?.message || error || '');
    if (message.toLowerCase().includes('failed to fetch')) {
      throw new Error(
        `Could not reach the "${functionName}" Supabase function. Check deployment, network access, and CORS.`,
      );
    }
    throw error;
  }

  if (response.status === 401 && !forceRefresh) {
    return callAuthenticatedEdgeFunctionRaw<T>(options, true);
  }

  const { data, text } = await parseResponseBody<T>(response, parseAs);

  if (!response.ok && throwOnError) {
    throw new Error(getErrorMessage(response, data, text));
  }

  return { data, response, text };
}

export async function callAuthenticatedEdgeFunction<T>(
  options: CallAuthenticatedEdgeFunctionOptions,
): Promise<T> {
  const result = await callAuthenticatedEdgeFunctionRaw<T>(options);
  return result.data;
}
