import { useState, useEffect, useRef, useCallback } from 'react';
import { Download, BarChart3, Clock, TrendingUp, TrendingDown, RefreshCw, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { callAuthenticatedEdgeFunctionRaw } from '../utils/supabaseEdge';

interface AnalyzedTrade {
  tradeTimestamp: string;
  conditionId: string;
  assetId: string;
  side: string;
  sizeShares: number;
  priceUsdc: number;
  priceCents: number;
  outcomeIndex: number;
  outcomeLabel: string;
  txHash: string;
  questionTitle: string;
  category: string;
  marketEndDate: string | null;
  marketClosed: boolean | null;
  winningOutcome: string | null;
  timeLeftMin: number | null;
  directionMapped: string;
  bestBidNow: number | null;
  bestAskNow: number | null;
  priceToBeatNow: number | null;
  finalPriceWhenClosed: number | null;
  cashflowUsdc: number;
  realizedPnlCalc: number;
  runningPositionQty: number;
  runningAvgCostUsdc: number;
}

interface AnalysisData {
  walletAddress: string;
  effectiveAddress: string;
  totalTrades: number;
  totalCashflow: number;
  totalRealizedPnlCalc: number;
  totalRealizedPnlOfficial: number | null;
  trades: AnalyzedTrade[];
  summary: {
    uniqueMarkets: number;
    closedPositions: number;
    priceToBeatCount: number;
    finalPriceCount: number;
  };
}

interface PreviousAnalysis {
  id: string;
  wallet_address: string;
  total_trades: number;
  total_pnl: number;
  win_rate: number;
  created_at: string;
}

const PROGRESS_MESSAGES = [
  "FETCHING TRADE HISTORY FROM POLYMARKET...",
  "RESOLVING PROXY WALLET ADDRESS...",
  "HARVESTING DATA API TRADES...",
  "FETCHING CLOSED POSITIONS...",
  "LOADING GAMMA METADATA...",
  "CALCULATING P&L WITH MOVING-AVERAGE COST BASIS...",
  "MAPPING DIRECTIONAL TRADES (UP/DOWN)...",
  "FETCHING ORDERBOOK SNAPSHOTS...",
  "COMPUTING TIME-TO-EXPIRY INTELLIGENCE...",
  "GENERATING COMPREHENSIVE REPORT..."
];

export function AnalysisPanel() {
  const { user } = useAuth();
  const [walletAddress, setWalletAddress] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState('');
  const [progressIndex, setProgressIndex] = useState(0);
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [checkingRateLimit, setCheckingRateLimit] = useState(true);
  const cooldownRef = useRef<NodeJS.Timeout | null>(null);
  const progressRef = useRef<NodeJS.Timeout | null>(null);

  const [previousAnalyses, setPreviousAnalyses] = useState<PreviousAnalysis[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [expandedTrades, setExpandedTrades] = useState(false);

  const checkRateLimit = useCallback(async () => {
    if (!user) return;
    setCheckingRateLimit(true);

    try {
      const { data } = await callAuthenticatedEdgeFunctionRaw<{ seconds_remaining?: number }>({
        functionName: 'wallet-analyzer',
        method: 'GET',
        query: { action: 'check-rate-limit' },
      });
      const secondsRemaining = data.seconds_remaining ?? 0;
      if (secondsRemaining > 0) {
        setCooldownSeconds(secondsRemaining);
      }
    } catch (err) {
      console.error('Error checking rate limit:', err);
    } finally {
      setCheckingRateLimit(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void checkRateLimit();
    }
    return () => {
      if (cooldownRef.current) clearInterval(cooldownRef.current);
      if (progressRef.current) clearInterval(progressRef.current);
    };
  }, [user, checkRateLimit]);

  useEffect(() => {
    if (cooldownSeconds > 0) {
      cooldownRef.current = setInterval(() => {
        setCooldownSeconds(prev => {
          if (prev <= 1) {
            if (cooldownRef.current) clearInterval(cooldownRef.current);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (cooldownRef.current) clearInterval(cooldownRef.current);
    };
  }, [cooldownSeconds]);

  async function analyzeWallet() {
    if (!user || !walletAddress || cooldownSeconds > 0) return;

    setAnalyzing(true);
    setError(null);
    setAnalysis(null);
    setCsv(null);
    setProgressIndex(0);
    setProgress(PROGRESS_MESSAGES[0]);

    progressRef.current = setInterval(() => {
      setProgressIndex(prev => {
        const next = Math.min(prev + 1, PROGRESS_MESSAGES.length - 1);
        setProgress(PROGRESS_MESSAGES[next]);
        return next;
      });
    }, 3000);

    try {
      const { data, response } = await callAuthenticatedEdgeFunctionRaw<{
        error?: string;
        seconds_remaining?: number;
        data?: AnalysisData;
        csv?: string;
      }>({
        functionName: 'wallet-analyzer',
        method: 'POST',
        query: { action: 'analyze' },
        body: { wallet_address: walletAddress },
        throwOnError: false,
      });

      if (!response.ok) {
        if (response.status === 429) {
          const secondsRemaining = data.seconds_remaining ?? 300;
          setCooldownSeconds(secondsRemaining);
          throw new Error(`Rate limited. Please wait ${formatTime(secondsRemaining)} before analyzing again.`);
        }
        throw new Error(data.error || 'Analysis failed');
      }

      if (!data.data) {
        throw new Error('Analysis response was empty');
      }

      setAnalysis(data.data);
      setCsv(data.csv ?? null);
      setProgress('ANALYSIS COMPLETE');

      setCooldownSeconds(300);
    } catch (err: any) {
      setError(err.message || 'Unknown error');
      setProgress('');
    } finally {
      if (progressRef.current) {
        clearInterval(progressRef.current);
        progressRef.current = null;
      }
      setAnalyzing(false);
    }
  }

  async function loadHistory() {
    if (!user) return;
    setLoadingHistory(true);

    try {
      const { data } = await callAuthenticatedEdgeFunctionRaw<{ analyses?: PreviousAnalysis[] }>({
        functionName: 'wallet-analyzer',
        method: 'GET',
        query: { action: 'history' },
      });
      setPreviousAnalyses(data.analyses || []);
      setShowHistory(true);
    } catch (err) {
      console.error('Error loading history:', err);
    } finally {
      setLoadingHistory(false);
    }
  }

  async function downloadHistoryCSV(analysisId: string, walletAddr: string) {
    if (!user) return;

    try {
      const { data } = await callAuthenticatedEdgeFunctionRaw<{ csv?: string }>({
        functionName: 'wallet-analyzer',
        method: 'GET',
        query: { action: 'get-csv', id: analysisId },
      });
      if (data.csv) {
        downloadCSV(data.csv, `wallet-analysis-${walletAddr.slice(0, 8)}-${new Date().toISOString().split('T')[0]}.csv`);
      }
    } catch (err) {
      console.error('Error downloading CSV:', err);
    }
  }

  function downloadCSV(csvContent: string, filename: string) {
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }

  function formatTime(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  if (checkingRateLimit) {
    return (
      <div className="p-8 text-center font-mono">
        <div className="text-white/70">LOADING...</div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="border border-white/20 p-6">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <BarChart3 className="w-6 h-6 text-green-500" />
              <h2 className="text-xl md:text-2xl font-mono">WALLET ANALYSIS</h2>
            </div>
            <div className="text-xs font-mono text-green-500">FREE ACCESS</div>
          </div>

          <div className="space-y-4">
            <div className="bg-white/5 border border-white/10 p-4">
              <h3 className="font-mono text-xs text-green-500 mb-3">FEATURES INCLUDED:</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-xs text-white/70">
                <div>COMPLETE TRADE HISTORY ANALYSIS</div>
                <div>REALIZED P&L (MOVING-AVERAGE COST)</div>
                <div>TIME-TO-EXPIRY INTELLIGENCE</div>
                <div>DIRECTION MAPPING (UP/DOWN)</div>
                <div>PRICE-TO-BEAT ORDERBOOK SNAPSHOTS</div>
                <div>FINAL SETTLEMENT PRICE TRACKING</div>
                <div>EXPORT TO CSV FOR FURTHER ANALYSIS</div>
                <div>PROXY WALLET AUTO-DETECTION</div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-mono text-white/70 mb-2">
                WALLET ADDRESS TO ANALYZE
              </label>
              <input
                type="text"
                value={walletAddress}
                onChange={(e) => setWalletAddress(e.target.value)}
                placeholder="0x..."
                className="w-full bg-black border border-white/30 px-4 py-3 font-mono text-sm focus:outline-none focus:border-green-500 text-white"
                disabled={analyzing}
              />
            </div>

            {cooldownSeconds > 0 && !analyzing && (
              <div className="bg-yellow-500/10 border border-yellow-500/30 p-4 flex items-center gap-3">
                <Clock className="w-5 h-5 text-yellow-500" />
                <div>
                  <p className="font-mono text-sm text-yellow-400">COOLDOWN ACTIVE</p>
                  <p className="font-mono text-xs text-white/50">
                    Next analysis available in {formatTime(cooldownSeconds)}
                  </p>
                </div>
                <div className="ml-auto font-mono text-2xl text-yellow-500">
                  {formatTime(cooldownSeconds)}
                </div>
              </div>
            )}

            <button
              onClick={analyzeWallet}
              disabled={!walletAddress || walletAddress.length < 10 || analyzing || cooldownSeconds > 0}
              className="w-full bg-green-500 hover:bg-green-600 disabled:bg-white/20 disabled:cursor-not-allowed text-black font-mono py-3 flex items-center justify-center gap-2 transition-colors"
            >
              {analyzing ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  ANALYZING...
                </>
              ) : cooldownSeconds > 0 ? (
                <>
                  <Clock className="w-4 h-4" />
                  WAIT {formatTime(cooldownSeconds)}
                </>
              ) : (
                <>
                  <TrendingUp className="w-4 h-4" />
                  ANALYZE WALLET
                </>
              )}
            </button>

            {progress && (
              <div className="bg-blue-500/10 border border-blue-500/30 p-4">
                <div className="flex items-center gap-2">
                  {analyzing && <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />}
                  <p className="text-xs font-mono text-blue-400">{progress}</p>
                </div>
                {analyzing && (
                  <div className="mt-2 h-1 bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-all duration-300"
                      style={{ width: `${((progressIndex + 1) / PROGRESS_MESSAGES.length) * 100}%` }}
                    />
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="bg-red-500/10 border border-red-500/30 p-4 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-mono text-sm text-red-400">ERROR</p>
                  <p className="font-mono text-xs text-white/70">{error}</p>
                </div>
              </div>
            )}

            {!analyzing && !analysis && !error && (
              <div className="bg-white/5 border border-white/10 p-4">
                <p className="text-xs font-mono text-white/50">
                  THE ANALYSIS ENGINE WILL FETCH ALL TRADES FROM POLYMARKET DATA API,
                  CALCULATE P&L WITH MOVING-AVERAGE COST BASIS, MAP DIRECTIONAL TRADES,
                  AND GENERATE A COMPREHENSIVE CSV REPORT. THIS MAY TAKE 30-90 SECONDS
                  FOR WALLETS WITH EXTENSIVE TRADING HISTORY.
                </p>
                <p className="text-xs font-mono text-yellow-500 mt-2">
                  RATE LIMIT: ONE ANALYSIS EVERY 5 MINUTES PER USER.
                </p>
              </div>
            )}
          </div>
        </div>

        {analysis && (
          <div className="border border-white/20 p-6 space-y-6">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-sm text-white/70">ANALYSIS RESULTS</h3>
              {csv && (
                <button
                  onClick={() => downloadCSV(csv, `wallet-analysis-${analysis.walletAddress.slice(0, 8)}-${new Date().toISOString().split('T')[0]}.csv`)}
                  className="flex items-center gap-2 px-4 py-2 bg-green-500 hover:bg-green-600 text-black font-mono text-xs transition-colors"
                >
                  <Download className="w-4 h-4" />
                  EXPORT CSV
                </button>
              )}
            </div>

            <div className="bg-white/5 border border-white/10 p-3">
              <div className="flex flex-wrap gap-4 text-xs font-mono">
                <div>
                  <span className="text-white/50">INPUT: </span>
                  <span className="text-white">{analysis.walletAddress.slice(0, 10)}...{analysis.walletAddress.slice(-8)}</span>
                </div>
                {analysis.effectiveAddress !== analysis.walletAddress && (
                  <div>
                    <span className="text-white/50">PROXY: </span>
                    <span className="text-yellow-400">{analysis.effectiveAddress.slice(0, 10)}...{analysis.effectiveAddress.slice(-8)}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-white/5 border border-white/10 p-4">
                <div className="text-xs font-mono text-white/50 mb-1">TOTAL TRADES</div>
                <div className="text-2xl font-mono text-white">{analysis.totalTrades}</div>
              </div>
              <div className="bg-white/5 border border-white/10 p-4">
                <div className="text-xs font-mono text-white/50 mb-1">UNIQUE MARKETS</div>
                <div className="text-2xl font-mono text-white">{analysis.summary.uniqueMarkets}</div>
              </div>
              <div className="bg-white/5 border border-white/10 p-4">
                <div className="text-xs font-mono text-white/50 mb-1">TOTAL CASHFLOW</div>
                <div className={`text-2xl font-mono ${analysis.totalCashflow >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                  ${analysis.totalCashflow.toFixed(2)}
                </div>
              </div>
              <div className="bg-white/5 border border-white/10 p-4">
                <div className="text-xs font-mono text-white/50 mb-1">REALIZED P&L</div>
                <div className={`text-2xl font-mono ${analysis.totalRealizedPnlCalc >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                  ${analysis.totalRealizedPnlCalc.toFixed(2)}
                </div>
              </div>
            </div>

            {analysis.totalRealizedPnlOfficial !== null && (
              <div className="bg-green-500/10 border border-green-500/30 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-mono text-white/50">OFFICIAL REALIZED P&L (CLOSED POSITIONS)</div>
                    <div className={`text-xl font-mono ${analysis.totalRealizedPnlOfficial >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                      ${analysis.totalRealizedPnlOfficial.toFixed(2)}
                    </div>
                  </div>
                  <div className="text-right text-xs font-mono text-white/50">
                    <div>POSITIONS: {analysis.summary.closedPositions}</div>
                    <div>PRICE DATA: {analysis.summary.priceToBeatCount} ORDERBOOK / {analysis.summary.finalPriceCount} FINAL</div>
                  </div>
                </div>
              </div>
            )}

            {analysis.trades.length > 0 && (
              <div className="bg-white/5 border border-white/10">
                <button
                  onClick={() => setExpandedTrades(!expandedTrades)}
                  className="w-full p-4 flex items-center justify-between hover:bg-white/5 transition-colors"
                >
                  <h4 className="font-mono text-xs text-white/70">
                    TRADE DETAILS ({analysis.trades.length} TRADES)
                  </h4>
                  {expandedTrades ? (
                    <ChevronUp className="w-4 h-4 text-white/50" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-white/50" />
                  )}
                </button>

                {expandedTrades && (
                  <div className="border-t border-white/10 max-h-96 overflow-y-auto">
                    <table className="w-full font-mono text-xs">
                      <thead className="sticky top-0 bg-black">
                        <tr className="border-b border-white/20">
                          <th className="text-left text-white/50 font-normal py-2 px-3">TIMESTAMP</th>
                          <th className="text-left text-white/50 font-normal py-2 px-3">MARKET</th>
                          <th className="text-center text-white/50 font-normal py-2 px-3">SIDE</th>
                          <th className="text-center text-white/50 font-normal py-2 px-3">DIR</th>
                          <th className="text-right text-white/50 font-normal py-2 px-3">SIZE</th>
                          <th className="text-right text-white/50 font-normal py-2 px-3">PRICE</th>
                          <th className="text-right text-white/50 font-normal py-2 px-3">P&L</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analysis.trades.slice(0, 100).map((trade, idx) => (
                          <tr key={idx} className="border-b border-white/5 hover:bg-white/5">
                            <td className="py-2 px-3 text-white/70">
                              {new Date(trade.tradeTimestamp).toLocaleString()}
                            </td>
                            <td className="py-2 px-3 text-white/90 max-w-[200px] truncate" title={trade.questionTitle}>
                              {trade.questionTitle.slice(0, 40)}...
                            </td>
                            <td className="py-2 px-3 text-center">
                              <span className={`px-2 py-0.5 ${trade.side === 'BUY' ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                                {trade.side}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-center">
                              <span className="flex items-center justify-center gap-1">
                                {trade.directionMapped.includes('UP') ? (
                                  <TrendingUp className="w-3 h-3 text-green-400" />
                                ) : trade.directionMapped.includes('DOWN') ? (
                                  <TrendingDown className="w-3 h-3 text-red-400" />
                                ) : null}
                                <span className="text-white/70">{trade.directionMapped}</span>
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right text-white/90">{trade.sizeShares.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-white/90">{trade.priceCents.toFixed(1)}c</td>
                            <td className={`py-2 px-3 text-right ${trade.realizedPnlCalc > 0 ? 'text-green-500' : trade.realizedPnlCalc < 0 ? 'text-red-500' : 'text-white/50'}`}>
                              {trade.realizedPnlCalc !== 0 ? `$${trade.realizedPnlCalc.toFixed(4)}` : '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {analysis.trades.length > 100 && (
                      <div className="p-3 text-center text-xs font-mono text-white/50 border-t border-white/10">
                        SHOWING 100 OF {analysis.trades.length} TRADES. EXPORT CSV FOR FULL DATA.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="border border-white/20 p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-mono text-sm text-white/70">PREVIOUS ANALYSES</h3>
            {!showHistory && (
              <button
                onClick={loadHistory}
                disabled={loadingHistory}
                className="px-4 py-2 bg-white/10 hover:bg-white/20 font-mono text-xs text-white transition-colors disabled:opacity-50"
              >
                {loadingHistory ? 'LOADING...' : 'LOAD HISTORY'}
              </button>
            )}
          </div>

          {showHistory ? (
            previousAnalyses.length === 0 ? (
              <p className="text-xs font-mono text-white/50">NO PREVIOUS ANALYSES YET.</p>
            ) : (
              <div className="space-y-2">
                {previousAnalyses.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white/5 border border-white/10 p-3 hover:bg-white/10 transition-colors"
                  >
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <div className="font-mono text-xs text-white mb-1">
                          {item.wallet_address.slice(0, 10)}...{item.wallet_address.slice(-8)}
                        </div>
                        <div className="flex gap-4 font-mono text-xs text-white/50">
                          <span>{item.total_trades} TRADES</span>
                          <span className={Number(item.total_pnl) >= 0 ? 'text-green-500' : 'text-red-500'}>
                            ${Number(item.total_pnl).toFixed(2)} P&L
                          </span>
                          <span>{Number(item.win_rate).toFixed(1)}% WIN</span>
                        </div>
                        <div className="font-mono text-xs text-white/30 mt-1">
                          {new Date(item.created_at).toLocaleString()}
                        </div>
                      </div>
                      <button
                        onClick={() => downloadHistoryCSV(item.id, item.wallet_address)}
                        className="flex items-center gap-1 px-3 py-1 bg-green-500 hover:bg-green-600 text-black font-mono text-xs transition-colors"
                      >
                        <Download className="w-3 h-3" />
                        CSV
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <p className="text-xs font-mono text-white/50">CLICK LOAD HISTORY TO VIEW PAST ANALYSES.</p>
          )}
        </div>
      </div>
    </div>
  );
}
