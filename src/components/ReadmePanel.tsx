import { useMemo } from 'react';
import { AlertCircle, Book, CheckCircle, Eye, Rocket, Shield, Zap } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { canAccessProtectedRuntimeModes } from '../utils/runtimeModeAccess';

export function ReadmePanel() {
  const { user } = useAuth();
  const canUseProtectedRuntimeModes = useMemo(() => canAccessProtectedRuntimeModes(user), [user]);

  return (
    <div className="p-4 md:p-8 max-w-6xl space-y-6">
      <div className="border-b border-white/20 pb-4">
        <div className="mb-2 flex items-center gap-3">
          <Book className="w-6 h-6 text-blue-400" />
          <h1 className="text-2xl md:text-3xl font-mono">POLYMARKET TRADER</h1>
        </div>
        <p className="font-mono text-sm text-white/70">
          {canUseProtectedRuntimeModes
            ? 'Server-side Polymarket bot with isolated dry run, shadow, canary, and live runtimes.'
            : 'Server-side Polymarket bot with isolated dry run and live runtimes.'}
        </p>
      </div>

      <section className="space-y-4">
        <h2 className="border-l-4 border-blue-400 pl-4 text-xl font-mono">HOW THE BOT RUNS</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-white/20 p-4">
            <CheckCircle className="mb-3 w-5 h-5 text-green-400" />
            <p className="font-mono text-xs text-white/70">
              The dashboard is a control surface. The bot loop, live market polling, order decisions, claims, and reporting run in Supabase edge functions and scheduled workers.
            </p>
          </div>
          <div className="border border-white/20 p-4">
            <Zap className="mb-3 w-5 h-5 text-yellow-400" />
            <p className="font-mono text-xs text-white/70">
              Each runtime gets its own `runtime_mode`, namespace, session identity, status key, lock key, positions, trades, logs, and balances.
            </p>
          </div>
          <div className="border border-white/20 p-4">
            <Shield className="mb-3 w-5 h-5 text-cyan-400" />
            <p className="font-mono text-xs text-white/70">
              {canUseProtectedRuntimeModes
                ? 'Runtime selection is validated before startup. Invalid mode combinations and unsafe canary configs fail fast instead of falling back silently.'
                : 'Runtime selection is validated before startup so unsupported or unsafe configs do not fall back silently.'}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="border-l-4 border-green-400 pl-4 text-xl font-mono">RUNTIME MODES</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border border-blue-500/40 bg-blue-500/5 p-4">
            <h3 className="mb-2 font-mono text-sm text-blue-300">DRY RUN</h3>
            <p className="font-mono text-xs text-white/70">
              Fully simulated trading. No live exchange side effects. Uses its own dry-run balance and persistence lane.
            </p>
          </div>
          {canUseProtectedRuntimeModes && (
            <div className="border border-yellow-500/40 bg-yellow-500/5 p-4">
              <div className="mb-2 flex items-center gap-2">
                <Eye className="w-4 h-4 text-yellow-300" />
                <h3 className="font-mono text-sm text-yellow-300">SHADOW</h3>
              </div>
              <p className="font-mono text-xs text-white/70">
                Uses production reads and the normal decision pipeline, but blocks live order, cancel, modify, claim, and webhook writes. It records what it would have done in shadow-specific state.
              </p>
            </div>
          )}
          {canUseProtectedRuntimeModes && (
            <div className="border border-orange-500/40 bg-orange-500/5 p-4">
              <div className="mb-2 flex items-center gap-2">
                <Rocket className="w-4 h-4 text-orange-300" />
                <h3 className="font-mono text-sm text-orange-300">CANARY</h3>
              </div>
              <p className="font-mono text-xs text-white/70">
                Real live execution path, but only when the explicit canary allowlists and caps permit the trade. Out-of-scope trades are rejected and counted separately.
              </p>
            </div>
          )}
          <div className="border border-green-500/40 bg-green-500/5 p-4">
            <h3 className="mb-2 font-mono text-sm text-green-300">LIVE</h3>
            <p className="font-mono text-xs text-white/70">
              Full production runtime. Real wallet balance, real order submission, standard execution rules, no canary rollout guardrails.
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="border-l-4 border-yellow-400 pl-4 text-xl font-mono">OPERATOR EXPECTATIONS</h2>
        <div className="space-y-3">
          <div className="border border-white/20 p-4">
            <p className="font-mono text-xs text-white/70">
              {canUseProtectedRuntimeModes
                ? 'Runtime selection lives inside the main trading/config flow. The dashboard resolves one active runtime at a time instead of splitting shadow and canary into separate navigation sections.'
                : 'Runtime selection lives inside the main trading/config flow and the dashboard resolves one active runtime at a time.'}
            </p>
          </div>
          <div className="border border-cyan-500/30 bg-cyan-500/5 p-4">
            <p className="font-mono text-xs text-cyan-200">
              Polymarket network access is intended to be operator-managed. End users should not paste personal proxy URLs into bot config; the platform gateway handles that centrally.
            </p>
          </div>
          <div className="border border-white/20 p-4">
            <p className="font-mono text-xs text-white/70">
              Saving config validates the selected runtime and stops active sessions before applying changes, so the worker does not continue running stale config in the background.
            </p>
          </div>
          <div className="border border-white/20 p-4">
            <p className="font-mono text-xs text-white/70">
              {canUseProtectedRuntimeModes
                ? 'Shadow and dry run keep isolated balances. Canary and live read the real wallet, but only canary enforces rollout limits like allowlists, max exposure, and max orders per minute.'
                : 'Dry run keeps an isolated simulated balance. Live reads the real wallet and uses the standard production execution path.'}
            </p>
          </div>
          {canUseProtectedRuntimeModes && (
            <div className="border border-white/20 p-4">
              <p className="font-mono text-xs text-white/70">
                Shadow and canary are allowlisted operator runtimes. All other accounts only see and use dry run and live mode.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="border-l-4 border-purple-400 pl-4 text-xl font-mono">EXAMPLE CONFIGS</h2>
        <div className="border border-white/20 p-6 space-y-3">
          <p className="font-mono text-xs text-white/70">
            Ready-to-edit TOML examples now live in `src/config/`:
          </p>
          <ul className="list-disc list-inside font-mono text-xs text-white/70 space-y-1">
            {canUseProtectedRuntimeModes && <li>`example.shadow.toml`</li>}
            {canUseProtectedRuntimeModes && <li>`example.canary.toml`</li>}
            <li>`example.live.toml`</li>
          </ul>
          {!canUseProtectedRuntimeModes && (
            <p className="font-mono text-[11px] text-white/50">
              `example.live.toml` is the standard production template for this account type.
            </p>
          )}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="border-l-4 border-red-400 pl-4 text-xl font-mono">SAFETY NOTES</h2>
        <div className="space-y-3">
          {canUseProtectedRuntimeModes && (
            <div className="border border-yellow-500/50 bg-yellow-500/10 p-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 text-yellow-400" />
                <p className="font-mono text-xs text-yellow-300">
                  Canary startup fails closed when allowlists or caps are missing or invalid. `canary` cannot be combined with `dry_run = true`.
                </p>
              </div>
            </div>
          )}
          <div className="border border-red-500/50 bg-red-500/10 p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 text-red-400" />
              <p className="font-mono text-xs text-red-300">
                {canUseProtectedRuntimeModes
                  ? 'Live mode places real orders with real funds. Shadow mode is the safest way to exercise the production read and decision path without allowing external write side effects.'
                  : 'Live mode places real orders with real funds. Dry run is the safest mode available on this account for fully simulated trading.'}
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
