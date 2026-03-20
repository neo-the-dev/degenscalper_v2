import { TradingConfig } from './configParser';
import { PolymarketApiService, LiveMarketData } from './polymarketApi';
import { MarketAnalysisService, MarketAnalysis } from './marketAnalysis';
import { PolymarketBalanceService } from './polymarketBalance';
import { supabase } from '../lib/supabase';

export interface ActivePosition {
  marketId: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnL: number;
  timeLeft: number;
}

export interface BotState {
  isRunning: boolean;
  activeMarkets: MarketAnalysis[];
  nextCycles: LiveMarketData[];
  activePositions: ActivePosition[];
  totalPnL: number;
  winRate: number;
  totalTrades: number;
}

export class AdvancedTradingBot {
  private user: any;
  private config: TradingConfig;
  private isRunning: boolean = false;
  private state: BotState;
  private updateInterval: number = 5000;
  private stateCallback: (state: BotState) => void;
  private logCallback: (message: string, type?: 'info' | 'error' | 'success' | 'warning') => void;

  constructor(
    user: any,
    config: TradingConfig,
    stateCallback: (state: BotState) => void,
    logCallback: (message: string, type?: 'info' | 'error' | 'success' | 'warning') => void
  ) {
    this.user = user;
    this.config = config;
    this.stateCallback = stateCallback;
    this.logCallback = logCallback;

    this.state = {
      isRunning: false,
      activeMarkets: [],
      nextCycles: [],
      activePositions: [],
      totalPnL: 0,
      winRate: 0,
      totalTrades: 0,
    };
  }

  async start() {
    if (this.isRunning) {
      this.log('Bot is already running', 'warning');
      return;
    }

    this.isRunning = true;
    this.state.isRunning = true;

    this.log('=== ADVANCED TRADING BOT STARTED ===', 'success');
    this.log(`Mode: ${this.config.mode?.dry_run ? 'DRY RUN' : 'LIVE TRADING'}`, 'info');

    await this.checkBalance();
    await this.loadActivePositions();
    await this.loadTradeStats();

    this.log('Fetching live market data from Polymarket...', 'info');

    this.runMainLoop();
  }

  stop() {
    this.isRunning = false;
    this.state.isRunning = false;
    this.log('=== TRADING BOT STOPPED ===', 'warning');
    this.publishState();
  }

  private async runMainLoop() {
    while (this.isRunning) {
      try {
        await this.updateMarkets();
        await this.analyzeMarkets();
        await this.executeTrading();
        await this.updatePositions();
        await this.claimWinnings();

        this.publishState();
      } catch (error: any) {
        this.log(`Error in main loop: ${error.message}`, 'error');
      }

      await this.sleep(this.updateInterval);
    }
  }

  private async updateMarkets() {
    try {
      const liveMarkets = await PolymarketApiService.getLiveMarkets();
      const nextCycles = await PolymarketApiService.getNextMarketCycles();

      this.state.nextCycles = nextCycles;

      this.log(`Found ${liveMarkets.length} active markets`, 'info');
    } catch (error: any) {
      this.log(`Error updating markets: ${error.message}`, 'error');
    }
  }

  private async analyzeMarkets() {
    try {
      const liveMarkets = await PolymarketApiService.getLiveMarkets();
      const analyses: MarketAnalysis[] = [];

      for (const market of liveMarkets) {
        const analysis = await MarketAnalysisService.analyzeMarket(
          market,
          this.config.trading?.buy_triggers || [],
          this.config.trading?.sell_triggers || []
        );

        analyses.push(analysis);

        if (analysis.buySignal && !this.hasPosition(market.marketId)) {
          this.log(
            `BUY SIGNAL: ${analysis.asset} ${analysis.marketType} ${analysis.direction} @ ${analysis.currentPrice.toFixed(2)}¢ | RevProb: ${(analysis.reversalProb * 100).toFixed(1)}% | Trigger: ${analysis.buyTriggerName}`,
            'success'
          );
        }

        if (analysis.sellSignal && this.hasPosition(market.marketId)) {
          this.log(
            `SELL SIGNAL: ${analysis.asset} ${analysis.marketType} ${analysis.direction} @ ${analysis.currentPrice.toFixed(2)}¢ | RevProb: ${(analysis.reversalProb * 100).toFixed(1)}% | Trigger: ${analysis.sellTriggerName}`,
            'warning'
          );
        }
      }

      this.state.activeMarkets = analyses;
    } catch (error: any) {
      this.log(`Error analyzing markets: ${error.message}`, 'error');
    }
  }

  private async executeTrading() {
    if (this.config.mode?.dry_run) {
      return;
    }

    for (const analysis of this.state.activeMarkets) {
      if (analysis.buySignal && !this.hasPosition(analysis.marketId)) {
        await this.executeBuy(analysis);
      }

      if (analysis.sellSignal && this.hasPosition(analysis.marketId)) {
        await this.executeSell(analysis);
      }
    }
  }

  private async executeBuy(analysis: MarketAnalysis) {
    const tradeSize = this.config.execution?.trade_size || 10;

    this.log(
      `Executing BUY: ${analysis.asset} ${analysis.marketType} ${analysis.direction} | Size: $${tradeSize}`,
      'info'
    );

    await this.logTrade({
      marketId: analysis.marketId,
      asset: analysis.asset,
      marketType: analysis.marketType,
      direction: analysis.direction,
      action: 'BUY',
      price: analysis.currentPrice,
      quantity: tradeSize / (analysis.currentPrice / 100),
      amount: tradeSize,
    });
  }

  private async executeSell(analysis: MarketAnalysis) {
    const position = this.state.activePositions.find(p => p.marketId === analysis.marketId);
    if (!position) return;

    this.log(
      `Executing SELL: ${analysis.asset} ${analysis.marketType} ${analysis.direction} | PnL: $${position.unrealizedPnL.toFixed(2)}`,
      'info'
    );

    await this.logTrade({
      marketId: analysis.marketId,
      asset: analysis.asset,
      marketType: analysis.marketType,
      direction: analysis.direction,
      action: 'SELL',
      price: analysis.currentPrice,
      quantity: position.quantity,
      amount: (position.quantity * analysis.currentPrice) / 100,
    });

    this.state.activePositions = this.state.activePositions.filter(p => p.marketId !== analysis.marketId);
  }

  private async updatePositions() {
    const updatedPositions: ActivePosition[] = [];

    for (const position of this.state.activePositions) {
      const analysis = this.state.activeMarkets.find(m => m.marketId === position.marketId);

      if (analysis) {
        const currentPrice = analysis.currentPrice;
        const unrealizedPnL = ((currentPrice - position.entryPrice) * position.quantity) / 100;

        updatedPositions.push({
          ...position,
          currentPrice,
          unrealizedPnL,
          timeLeft: analysis.timeLeft,
        });
      } else {
        updatedPositions.push(position);
      }
    }

    this.state.activePositions = updatedPositions;
  }

  private async claimWinnings() {
    if (this.config.mode?.dry_run) return;
  }

  private async checkBalance() {
    try {
      if (this.config.mode?.dry_run) {
        const balance = this.config.mode?.dry_run_initial_balance || 1000;
        this.log(`Dry run balance: $${balance.toFixed(2)}`, 'info');
      } else {
        const walletAddress = this.config.credentials?.poly_funder;
        if (walletAddress) {
          const balance = await PolymarketBalanceService.getBalanceByAddress(walletAddress);
          this.log(`Wallet balance: $${balance.totalBalance.toFixed(2)}`, 'info');
        }
      }
    } catch (error: any) {
      this.log(`Error checking balance: ${error.message}`, 'error');
    }
  }

  private async loadActivePositions() {
    try {
      const { data, error } = await supabase
        .from('trades')
        .select('*')
        .eq('user_id', this.user.id)
        .eq('status', 'open')
        .order('created_at', { ascending: false });

      if (error) throw error;

      this.state.activePositions = (data || []).map((trade: any) => ({
        marketId: trade.market_id,
        asset: trade.asset,
        marketType: trade.market_type,
        direction: trade.direction,
        quantity: trade.quantity,
        entryPrice: trade.entry_price,
        currentPrice: trade.entry_price,
        unrealizedPnL: 0,
        timeLeft: 0,
      }));

      this.log(`Loaded ${this.state.activePositions.length} active positions`, 'info');
    } catch (error: any) {
      this.log(`Error loading positions: ${error.message}`, 'error');
    }
  }

  private async loadTradeStats() {
    try {
      const { data, error } = await supabase
        .from('trades')
        .select('profit_loss, status')
        .eq('user_id', this.user.id);

      if (error) throw error;

      const trades = data || [];
      this.state.totalTrades = trades.length;

      const totalPnL = trades.reduce((sum, t) => sum + (t.profit_loss || 0), 0);
      this.state.totalPnL = totalPnL;

      const wins = trades.filter(t => t.profit_loss > 0).length;
      this.state.winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;
    } catch (error: any) {
      this.log(`Error loading stats: ${error.message}`, 'error');
    }
  }

  private hasPosition(marketId: string): boolean {
    return this.state.activePositions.some(p => p.marketId === marketId);
  }

  private async logTrade(trade: any) {
    try {
      await supabase.from('trades').insert({
        user_id: this.user.id,
        market_id: trade.marketId,
        asset: trade.asset,
        market_type: trade.marketType,
        direction: trade.direction,
        action: trade.action,
        quantity: trade.quantity,
        entry_price: trade.price,
        current_price: trade.price,
        amount: trade.amount,
        status: trade.action === 'BUY' ? 'open' : 'closed',
      });
    } catch (error: any) {
      this.log(`Error logging trade: ${error.message}`, 'error');
    }
  }

  private publishState() {
    this.stateCallback(this.state);
  }

  private log(message: string, type: 'info' | 'error' | 'success' | 'warning' = 'info') {
    this.logCallback(message, type);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
