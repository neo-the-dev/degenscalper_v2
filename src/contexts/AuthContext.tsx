import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { supabase, User } from '../lib/supabase';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import {
  AUTH_RATE_LIMIT_MESSAGE,
  clearLocalSupabaseSession,
  describeAuthError,
  isAuthenticationError,
} from '../utils/supabaseEdge';
import { getRuntimeModeSchemaFailureMessage, isRuntimeModeSchemaError } from '../utils/runtimeModeSchema';

interface AuthContextType {
  user: User | null;
  supabaseUser: SupabaseUser | null;
  loading: boolean;
  signUp: (email: string, password: string, username: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [supabaseUser, setSupabaseUser] = useState<SupabaseUser | null>(null);
  const [loading, setLoading] = useState(true);

  const clearAuthState = useCallback(() => {
    setUser(null);
    setSupabaseUser(null);
  }, []);

  const ensureUserBootstrap = useCallback(async (
    authUser: SupabaseUser,
    preferredUsername?: string | null,
  ): Promise<boolean> => {
    const fallbackUsername = authUser.email?.split('@')[0] || `user-${authUser.id.slice(0, 8)}`;
    const username = String(
      preferredUsername
      || authUser.user_metadata?.username
      || fallbackUsername,
    ).trim();

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const { error: profileError } = await supabase
          .from('users')
          .upsert({
            id: authUser.id,
            email: authUser.email,
            username,
          }, {
            onConflict: 'id',
            ignoreDuplicates: true,
          });

        if (profileError) {
          throw profileError;
        }

        const configPayload = {
          user_id: authUser.id,
          config_data: {
            mode: {
              mode: 'dry_run',
              dry_run: true,
              shadow: false,
              canary: false,
              dry_run_initial_balance: 1000,
              current_dry_balance: 1000,
              shadow_initial_balance: 1000,
              current_shadow_balance: 1000,
              canary_constraints: {
                allowed_assets: ['BTC'],
                allowed_market_types: ['15m'],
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
          runtime_mode: 'dry_run',
        };

        let { error: configError } = await supabase
          .from('trading_configs')
          .upsert(configPayload, {
            onConflict: 'user_id',
            ignoreDuplicates: true,
          });

        if (configError && isRuntimeModeSchemaError(configError)) {
          const { runtime_mode: _legacyRuntimeMode, ...legacyPayload } = configPayload;
          const retry = await supabase
            .from('trading_configs')
            .upsert(legacyPayload, {
              onConflict: 'user_id',
              ignoreDuplicates: true,
            });
          configError = retry.error ?? null;
          if (configError) {
            console.warn(getRuntimeModeSchemaFailureMessage('trading_configs.runtime_mode'));
          }
        }

        if (configError) {
          throw configError;
        }

        return true;
      } catch (error) {
        console.error(`Failed to bootstrap account (attempt ${attempt}):`, error);
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        }
      }
    }

    return false;
  }, []);

  const fetchUserProfile = useCallback(async (authUser: SupabaseUser, retries = 3): Promise<boolean> => {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const { data, error } = await supabase
          .from('users')
          .select('*')
          .eq('id', authUser.id)
          .maybeSingle();

        if (error) {
          console.error(`Error fetching user profile (attempt ${attempt}):`, error);
          if (isAuthenticationError(error)) {
            await clearLocalSupabaseSession();
            clearAuthState();
            return false;
          }
          if (attempt < retries) {
            await new Promise(r => setTimeout(r, 1000 * attempt));
            continue;
          }
          return false;
        }

        if (data) {
          const { data: configRow, error: configError } = await supabase
            .from('trading_configs')
            .select('user_id')
            .eq('user_id', authUser.id)
            .maybeSingle();

          if (configError) {
            console.error(`Error fetching trading config bootstrap state (attempt ${attempt}):`, configError);
            if (attempt < retries) {
              await new Promise(r => setTimeout(r, 1000 * attempt));
              continue;
            }
            return false;
          }

          if (!configRow) {
            const bootstrapped = await ensureUserBootstrap(authUser, data.username);
            if (!bootstrapped) {
              await clearLocalSupabaseSession();
              clearAuthState();
              return false;
            }
          }

          setUser(data);
          return true;
        } else {
          const bootstrapped = await ensureUserBootstrap(authUser);
          if (bootstrapped) {
            continue;
          }

          console.warn('User profile not found, signing out...');
          await clearLocalSupabaseSession();
          clearAuthState();
          return false;
        }
      } catch (err) {
        console.error(`Error in fetchUserProfile (attempt ${attempt}):`, err);
        if (isAuthenticationError(err)) {
          await clearLocalSupabaseSession();
          clearAuthState();
          return false;
        }
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
    }
    return false;
  }, [clearAuthState, ensureUserBootstrap]);

  useEffect(() => {
    let mounted = true;

    const initAuth = async () => {
      const maxWait = setTimeout(() => {
        if (mounted) {
          console.warn('Auth initialization timed out, showing login');
          setLoading(false);
        }
      }, 5000);

      try {
        const { data: { session } } = await supabase.auth.getSession();

        if (!mounted) return;

        if (session?.user) {
          setSupabaseUser(session.user);
          const loaded = await fetchUserProfile(session.user);
          if (!loaded) {
            await clearLocalSupabaseSession();
            clearAuthState();
          }
        } else {
          clearAuthState();
        }
      } catch (error) {
        console.error('Error loading session:', error);
        await clearLocalSupabaseSession();
        clearAuthState();
      } finally {
        clearTimeout(maxWait);
        if (mounted) {
          setLoading(false);
        }
      }
    };

    initAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      (async () => {
        try {
          if (event === 'SIGNED_OUT') {
            clearAuthState();
            return;
          }

          setSupabaseUser(session?.user ?? null);
          if (session?.user) {
            await fetchUserProfile(session.user);
          } else {
            clearAuthState();
          }
        } catch (error) {
          console.error('Error in auth state change:', error);
          if (isAuthenticationError(error)) {
            await clearLocalSupabaseSession();
            clearAuthState();
          }
        }
      })();
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [clearAuthState, fetchUserProfile]);

  async function signUp(email: string, password: string, username: string) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          username,
        },
      },
    });

    if (error) throw error;
    if (!data.user) throw new Error('Signup failed');

    const bootstrapped = await ensureUserBootstrap(data.user, username);
    if (!bootstrapped) {
      await clearLocalSupabaseSession();
      throw new Error('Account created, but setup did not finish. Please sign in again to complete provisioning.');
    }
  }

  async function signIn(email: string, password: string) {
    await clearLocalSupabaseSession();

    const maxRetries = 3;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('Connection timeout'));
        }, 15000);
      });

      try {
        const authPromise = supabase.auth.signInWithPassword({
          email,
          password,
        });

        const { data, error } = await Promise.race([authPromise, timeoutPromise]);

        if (timeoutId) clearTimeout(timeoutId);

        if (error) {
          const msg = describeAuthError(error, error.message || 'Authentication failed');
          const status = (error as any).status;
          const isServerError = msg.includes('timeout') || msg.includes('504') ||
            msg.includes('500') || msg.includes('fetch') || msg.includes('network') ||
            status === 504 || status === 500 || status === 503;

          if (isServerError && attempt < maxRetries) {
            console.log(`Auth attempt ${attempt} failed, retrying in ${attempt * 2}s...`);
            await new Promise(r => setTimeout(r, attempt * 2000));
            lastError = new Error(msg);
            continue;
          }

          if (msg.includes('Invalid login credentials')) {
            throw new Error('Invalid email or password');
          }

          if (msg === AUTH_RATE_LIMIT_MESSAGE) {
            throw new Error(AUTH_RATE_LIMIT_MESSAGE);
          }

          throw new Error(msg);
        }

        if (data.user) {
          setSupabaseUser(data.user);
          await fetchUserProfile(data.user);
          return;
        }
      } catch (err: any) {
        if (timeoutId) clearTimeout(timeoutId);
        const msg = describeAuthError(err, err?.message || 'Authentication failed');
        const isServerError = msg.includes('timeout') || msg.includes('504') ||
          msg.includes('500') || msg.includes('unavailable') || msg.includes('fetch') ||
          msg.includes('network') || msg.includes('Connection');

        if (isServerError && attempt < maxRetries) {
          console.log(`Auth attempt ${attempt} failed, retrying in ${attempt * 2}s...`);
          await new Promise(r => setTimeout(r, attempt * 2000));
          lastError = err;
          continue;
        }

        if (msg.includes('Invalid login credentials')) {
          throw new Error('Invalid email or password');
        }

        throw new Error(msg);
      }
    }

    throw lastError || new Error('Server is temporarily unavailable. Please try again.');
  }

  async function signOut() {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
    clearAuthState();
  }

  return (
    <AuthContext.Provider value={{ user, supabaseUser, loading, signUp, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
