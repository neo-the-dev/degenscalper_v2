import { supabase } from '../lib/supabase';

export interface Trade {
  id: string;
  market: string;
  side: 'BUY' | 'SELL';
  outcome: string;
  shares: number;
  price: number;
  value: number;
  timestamp: number;
  market_type?: string;
  asset?: string;
}

export interface Position {
  market: string;
  outcome: string;
  shares: number;
  avgCost: number;
  currentPrice: number;
  unrealizedPnL: number;
  marketType?: string;
  asset?: string;
  timeLeft?: number;
  priceTooBeat?: number;
  direction?: 'UP' | 'DOWN';
}

export interface WalletAnalysis {
  walletAddress: string;
  totalTrades: number;
  totalPnL: number;
  realizedPnL: number;
  unrealizedPnL: number;
  winRate: number;
  totalWins: number;
  totalLosses: number;
  avgWinSize: number;
  avgLossSize: number;
  positions: Position[];
  closedTrades: Array<{
    market: string;
    outcome: string;
    pnl: number;
    shares: number;
    avgBuyPrice: number;
    avgSellPrice: number;
  }>;
  rawTrades: Trade[];
}

export class WalletAnalysisService {
  private static CLOB_API = 'https://clob.polymarket.com';
  private static GAMMA_API = 'https://gamma-api.polymarket.com';

  static async fetchAllTrades(walletAddress: string): Promise<Trade[]> {
    const trades: Trade[] = [];
    let nextCursor: string | null = null;
    let page = 0;

    try {
      do {
        page++;
        const url: string = nextCursor
          ? `${this.CLOB_API}/trades?maker=${walletAddress}&next_cursor=${nextCursor}`
          : `${this.CLOB_API}/trades?maker=${walletAddress}`;

        const response: Response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Failed to fetch trades: ${response.statusText}`);
        }

        const data: { data?: Array<any>; next_cursor?: string | null } = await response.json();

        if (data.data && Array.isArray(data.data)) {
          for (const trade of data.data) {
            trades.push({
              id: trade.id || `${trade.timestamp}-${Math.random()}`,
              market: trade.market || trade.asset_id || 'Unknown',
              side: trade.side === 'BUY' || trade.side === 'buy' ? 'BUY' : 'SELL',
              outcome: trade.outcome || 'Unknown',
              shares: parseFloat(trade.size || trade.shares || '0'),
              price: parseFloat(trade.price || '0'),
              value: parseFloat(trade.size || '0') * parseFloat(trade.price || '0'),
              timestamp: parseInt(trade.timestamp) * 1000,
            });
          }
        }

        nextCursor = data.next_cursor || null;

        if (nextCursor) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      } while (nextCursor && page < 100);

      trades.sort((a, b) => a.timestamp - b.timestamp);
      return trades;
    } catch (error) {
      console.error('Error fetching trades:', error);
      throw error;
    }
  }

  static async getMarketInfo(tokenId: string): Promise<{
    question?: string;
    endDate?: string;
    settled?: boolean;
    winningOutcome?: string;
    currentPrice?: number;
  }> {
    try {
      const response = await fetch(`${this.GAMMA_API}/markets/${tokenId}`);
      if (!response.ok) return {};

      const data = await response.json();
      return {
        question: data.question,
        endDate: data.end_date_iso,
        settled: data.closed && data.resolved,
        winningOutcome: data.winning_outcome,
        currentPrice: data.tokens?.[0]?.price,
      };
    } catch {
      return {};
    }
  }

  static calculateMovingAverage(trades: Trade[]): WalletAnalysis {
    const positions = new Map<string, {
      totalShares: number;
      totalCost: number;
      buys: Trade[];
      sells: Trade[];
    }>();

    for (const trade of trades) {
      const key = `${trade.market}-${trade.outcome}`;

      if (!positions.has(key)) {
        positions.set(key, {
          totalShares: 0,
          totalCost: 0,
          buys: [],
          sells: [],
        });
      }

      const pos = positions.get(key)!;

      if (trade.side === 'BUY') {
        pos.totalShares += trade.shares;
        pos.totalCost += trade.value;
        pos.buys.push(trade);
      } else {
        pos.totalShares -= trade.shares;
        pos.totalCost -= trade.value;
        pos.sells.push(trade);
      }
    }

    const openPositions: Position[] = [];
    const closedTrades: Array<{
      market: string;
      outcome: string;
      pnl: number;
      shares: number;
      avgBuyPrice: number;
      avgSellPrice: number;
    }> = [];

    let realizedPnL = 0;
    let unrealizedPnL = 0;
    let totalWins = 0;
    let totalLosses = 0;
    let totalWinAmount = 0;
    let totalLossAmount = 0;

    for (const [key, pos] of positions.entries()) {
      const [market, outcome] = key.split('-');

      const totalBuyShares = pos.buys.reduce((sum, t) => sum + t.shares, 0);
      const totalSellShares = pos.sells.reduce((sum, t) => sum + t.shares, 0);
      const totalBuyValue = pos.buys.reduce((sum, t) => sum + t.value, 0);
      const totalSellValue = pos.sells.reduce((sum, t) => sum + t.value, 0);

      const avgBuyPrice = totalBuyShares > 0 ? totalBuyValue / totalBuyShares : 0;
      const avgSellPrice = totalSellShares > 0 ? totalSellValue / totalSellShares : 0;

      const soldShares = Math.min(totalBuyShares, totalSellShares);
      if (soldShares > 0) {
        const tradePnL = (avgSellPrice - avgBuyPrice) * soldShares;
        realizedPnL += tradePnL;

        closedTrades.push({
          market,
          outcome,
          pnl: tradePnL,
          shares: soldShares,
          avgBuyPrice,
          avgSellPrice,
        });

        if (tradePnL > 0) {
          totalWins++;
          totalWinAmount += tradePnL;
        } else if (tradePnL < 0) {
          totalLosses++;
          totalLossAmount += Math.abs(tradePnL);
        }
      }

      if (pos.totalShares > 0.001) {
        const avgCost = pos.totalCost / pos.totalShares;
        const currentPrice = avgCost;
        const posUnrealized = (currentPrice - avgCost) * pos.totalShares;
        unrealizedPnL += posUnrealized;

        openPositions.push({
          market,
          outcome,
          shares: pos.totalShares,
          avgCost,
          currentPrice,
          unrealizedPnL: posUnrealized,
        });
      }
    }

    const totalPnL = realizedPnL + unrealizedPnL;
    const winRate = (totalWins + totalLosses) > 0
      ? (totalWins / (totalWins + totalLosses)) * 100
      : 0;

    return {
      walletAddress: '',
      totalTrades: trades.length,
      totalPnL,
      realizedPnL,
      unrealizedPnL,
      winRate,
      totalWins,
      totalLosses,
      avgWinSize: totalWins > 0 ? totalWinAmount / totalWins : 0,
      avgLossSize: totalLosses > 0 ? totalLossAmount / totalLosses : 0,
      positions: openPositions,
      closedTrades,
      rawTrades: trades,
    };
  }

  static async analyzeWallet(walletAddress: string, onProgress?: (message: string) => void): Promise<WalletAnalysis> {
    onProgress?.('Fetching trade history from Polymarket...');
    const trades = await this.fetchAllTrades(walletAddress);

    onProgress?.(`Fetched ${trades.length} trades, calculating P&L...`);
    const analysis = this.calculateMovingAverage(trades);
    analysis.walletAddress = walletAddress;

    onProgress?.('Fetching current market prices...');
    for (const position of analysis.positions) {
      const marketInfo = await this.getMarketInfo(position.market);
      if (marketInfo.currentPrice) {
        position.currentPrice = marketInfo.currentPrice;
        position.unrealizedPnL = (position.currentPrice - position.avgCost) * position.shares;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    analysis.unrealizedPnL = analysis.positions.reduce((sum, p) => sum + p.unrealizedPnL, 0);
    analysis.totalPnL = analysis.realizedPnL + analysis.unrealizedPnL;

    onProgress?.('Analysis complete!');
    return analysis;
  }

  static async saveAnalysis(userId: string, analysis: WalletAnalysis): Promise<string> {
    const csvData = this.generateCSV(analysis);

    const { data, error } = await supabase
      .from('wallet_analyses')
      .insert({
        user_id: userId,
        wallet_address: analysis.walletAddress,
        analysis_data: analysis,
        csv_data: csvData,
        total_trades: analysis.totalTrades,
        total_pnl: analysis.totalPnL,
        win_rate: analysis.winRate,
      })
      .select()
      .single();

    if (error) throw error;
    return data.id;
  }

  static async getPreviousAnalyses(userId: string): Promise<Array<{
    id: string;
    wallet_address: string;
    total_trades: number;
    total_pnl: number;
    win_rate: number;
    created_at: string;
  }>> {
    const { data, error } = await supabase
      .from('wallet_analyses')
      .select('id, wallet_address, total_trades, total_pnl, win_rate, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  }

  static async getAnalysis(userId: string, analysisId: string): Promise<WalletAnalysis | null> {
    const { data, error } = await supabase
      .from('wallet_analyses')
      .select('analysis_data')
      .eq('user_id', userId)
      .eq('id', analysisId)
      .maybeSingle();

    if (error || !data) return null;
    return data.analysis_data as WalletAnalysis;
  }

  static async getAnalysisCSV(userId: string, analysisId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from('wallet_analyses')
      .select('csv_data')
      .eq('user_id', userId)
      .eq('id', analysisId)
      .maybeSingle();

    if (error || !data) return null;
    return data.csv_data;
  }

  static generateCSV(analysis: WalletAnalysis): string {
    const lines: string[] = [];

    lines.push('WALLET ANALYSIS REPORT');
    lines.push(`Wallet Address: ${analysis.walletAddress}`);
    lines.push(`Total Trades: ${analysis.totalTrades}`);
    lines.push(`Total P&L: $${analysis.totalPnL.toFixed(2)}`);
    lines.push(`Realized P&L: $${analysis.realizedPnL.toFixed(2)}`);
    lines.push(`Unrealized P&L: $${analysis.unrealizedPnL.toFixed(2)}`);
    lines.push(`Win Rate: ${analysis.winRate.toFixed(2)}%`);
    lines.push(`Wins/Losses: ${analysis.totalWins}/${analysis.totalLosses}`);
    lines.push('');

    lines.push('OPEN POSITIONS');
    lines.push('Market,Outcome,Shares,Avg Cost,Current Price,Unrealized P&L');
    for (const pos of analysis.positions) {
      lines.push(`"${pos.market}","${pos.outcome}",${pos.shares.toFixed(4)},${pos.avgCost.toFixed(4)},${pos.currentPrice.toFixed(4)},${pos.unrealizedPnL.toFixed(2)}`);
    }
    lines.push('');

    lines.push('CLOSED TRADES');
    lines.push('Market,Outcome,Shares,Avg Buy Price,Avg Sell Price,P&L');
    for (const trade of analysis.closedTrades) {
      lines.push(`"${trade.market}","${trade.outcome}",${trade.shares.toFixed(4)},${trade.avgBuyPrice.toFixed(4)},${trade.avgSellPrice.toFixed(4)},${trade.pnl.toFixed(2)}`);
    }
    lines.push('');

    lines.push('ALL TRADES');
    lines.push('Timestamp,Market,Side,Outcome,Shares,Price,Value');
    for (const trade of analysis.rawTrades) {
      const date = new Date(trade.timestamp).toISOString();
      lines.push(`${date},"${trade.market}",${trade.side},"${trade.outcome}",${trade.shares.toFixed(4)},${trade.price.toFixed(4)},${trade.value.toFixed(2)}`);
    }

    return lines.join('\n');
  }

  static downloadCSV(csv: string, filename: string) {
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }
}
