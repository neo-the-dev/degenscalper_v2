import { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { TradingPanel } from './TradingPanel';
import { LogDisplay } from './LogDisplay';
import { WalletSetup } from './WalletSetup';
import { ConfigPanel } from './ConfigPanel';
import { ReadmePanel } from './ReadmePanel';
import { WebhookPanel } from './WebhookPanel';
import { AnalysisPanel } from './AnalysisPanel';
import { HistoryPanel } from './HistoryPanel';
import { DisclaimerModal } from './DisclaimerModal';
import { Terminal, LogOut, Wallet, Settings, Activity, Book, Webhook, BarChart3, History } from 'lucide-react';
import { getWalletVaultStatus } from '../utils/walletVault';
import { isAuthenticationError } from '../utils/supabaseEdge';

type View = 'trading' | 'wallet' | 'config' | 'history' | 'logs' | 'analysis' | 'webhook' | 'readme';

export function Dashboard() {
  const { user, signOut } = useAuth();
  const [view, setView] = useState<View>('trading');
  const [hasWallet, setHasWallet] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;

    setLoading(true);
    let cancelled = false;

    void (async () => {
      try {
        const status = await getWalletVaultStatus();
        if (cancelled) return;
        setHasWallet(status.hasWallet);

        if (!status.hasWallet) {
          setView('wallet');
        }
      } catch (error) {
        if (!cancelled && !isAuthenticationError(error)) {
          console.error('Failed to check wallet vault status:', error);
        }
        if (cancelled) return;
        setHasWallet(false);
        setView('wallet');
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user]);

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <p className="font-mono">LOADING...</p>
      </div>
    );
  }

  return (
    <>
      <DisclaimerModal />

    <div className="min-h-screen bg-black text-white">
      <header className="border-b border-white/20 bg-black">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Terminal className="w-6 h-6" />
              <h1 className="text-lg md:text-xl font-mono">POLYMARKET_TRADER</h1>
            </div>

            <div className="flex items-center gap-3 md:gap-6">
              <div className="font-mono text-xs md:text-sm text-white/70">
                <span className="hidden sm:inline">USER: </span>
                <span className="text-white">{user?.username}</span>
              </div>
              <button
                onClick={() => signOut()}
                className="flex items-center gap-2 font-mono text-xs md:text-sm hover:text-white/70"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">LOGOUT</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="flex flex-col md:flex-row h-[calc(100vh-73px)]">
        <nav className="w-full md:w-64 border-b md:border-b-0 md:border-r border-white/20 bg-black p-4">
          <div className="flex md:flex-col gap-2 overflow-x-auto md:overflow-x-visible">
            <button
              onClick={() => setView('trading')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'trading'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Activity className="w-4 h-4" />
              <span className="hidden md:inline">TRADING</span>
            </button>

            <button
              onClick={() => setView('wallet')}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'wallet' ? 'bg-white text-black' : 'hover:bg-white/10'
              }`}
            >
              <Wallet className="w-4 h-4" />
              <span className="hidden md:inline">WALLET</span>
            </button>

            <button
              onClick={() => setView('config')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'config'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Settings className="w-4 h-4" />
              <span className="hidden md:inline">CONFIG</span>
            </button>

            <button
              onClick={() => setView('history')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'history'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <History className="w-4 h-4" />
              <span className="hidden md:inline">HISTORY</span>
            </button>

            <button
              onClick={() => setView('logs')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'logs'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Terminal className="w-4 h-4" />
              <span className="hidden md:inline">LOGS</span>
            </button>

            <button
              onClick={() => setView('analysis')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'analysis'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span className="hidden md:inline">ANALYSE</span>
            </button>

            <button
              onClick={() => setView('webhook')}
              disabled={!hasWallet}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'webhook'
                  ? 'bg-white text-black'
                  : hasWallet
                  ? 'hover:bg-white/10'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Webhook className="w-4 h-4" />
              <span className="hidden md:inline">WEBHOOK</span>
            </button>

            <button
              onClick={() => setView('readme')}
              className={`flex-1 md:w-full whitespace-nowrap flex items-center justify-center md:justify-start gap-3 px-4 py-3 font-mono text-sm transition-colors ${
                view === 'readme' ? 'bg-white text-black' : 'hover:bg-white/10'
              }`}
            >
              <Book className="w-4 h-4" />
              <span className="hidden md:inline">README</span>
            </button>
          </div>

          {!hasWallet && (
            <div className="hidden md:block mt-6 p-4 border border-yellow-500/50 bg-yellow-500/10">
              <p className="text-xs font-mono text-yellow-400">
                WARNING: Setup wallet first
              </p>
            </div>
          )}

          <div className="mt-auto pt-6 border-t border-white/10 hidden md:block">
            <div className="space-y-3">
              <p className="text-xs font-mono text-white/40 text-center">
                Built By DegenStudios
              </p>
              <a
                href="https://discord.gg/4TG2nUU5KF"
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full bg-indigo-600 hover:bg-indigo-700 text-white text-center px-4 py-2 font-mono text-xs transition-colors"
              >
                JOIN DISCORD
              </a>
            </div>
          </div>
        </nav>

        <main className="flex-1 overflow-auto">
          {view === 'trading' && <TradingPanel />}
          {view === 'wallet' && <WalletSetup onWalletCreated={() => setHasWallet(true)} />}
          {view === 'config' && <ConfigPanel />}
          {view === 'history' && <HistoryPanel />}
          {view === 'logs' && <LogDisplay />}
          {view === 'analysis' && <AnalysisPanel />}
          {view === 'webhook' && <WebhookPanel />}
          {view === 'readme' && <ReadmePanel />}
        </main>
      </div>
    </div>
    </>
  );
}
