import { BuyTrigger, SellTrigger, TradingConfig } from './configParser';
import { MarketDataService } from './marketData';
import { PolymarketBalanceService } from './polymarketBalance';
import { HistoricalDataService, Asset, Timeframe } from './historicalDataService';
import { supabase } from '../lib/supabase';

export interface MarketData {
  marketId: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  currentPrice: number;
  targetPrice: number;
  cryptoPrice: number;
  timeLeft: number;
  reversalProb: number;
  quartile: number;
  bestBid: number;
  bestAsk: number;
  midpoint: number;
}

export interface PositionData {
  marketId: string;
  asset: string;
  marketType: string;
  direction: string;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
}

const MIN_BET_SIZE = 10; // $10 minimum bet

export class TradingEngine {
  private user: any;
  private config: Partial<TradingConfig>;
  private log: (message: string, type?: 'info' | 'error' | 'success' | 'warning') => void;
  private isRunning: boolean = false;
  private markets: any[] = [];
  private positions: Map<string, PositionData> = new Map();
  private isAnalyzing: boolean = false;
  private currentRoundActive: boolean = false;

  constructor(user: any, config: Partial<TradingConfig>, logCallback: (message: string, type?: 'info' | 'error' | 'success' | 'warning') => void) {
    this.user = user;
    this.config = config;
    this.log = logCallback;
  }

  async start() {
    this.isRunning = true;

    // Log startup information
    this.log('=== BOT STARTING ===', 'success');
    await this.logToDatabase('INFO', 'Trading engine started');

    // Check funder wallet
    await this.logFunderWallet();

    // Check balance
    await this.logBalance();

    // Log bet size
    await this.logBetSize();

    // Start analysis
    this.log('Starting market analysis...', 'info');
    this.isAnalyzing = true;

    this.runLoop();
  }

  stop() {
    this.isRunning = false;
    this.log('TRADING ENGINE STOPPED', 'warning');
  }

  private async logFunderWallet() {
    try {
      const { data: config } = await supabase
        .from('trading_configs')
        .select('poly_funder, config_data')
        .eq('user_id', this.user.id)
        .maybeSingle();

      const funder = config?.poly_funder || config?.config_data?.credentials?.poly_funder || 'Not configured';
      this.log(`Funder wallet: ${funder}`, 'info');

      if (funder === 'Not configured') {
        this.log('WARNING: No funder wallet configured. Please add in CONFIG tab.', 'error');
      }
    } catch (error: any) {
      this.log(`Error loading funder wallet: ${error.message}`, 'error');
    }
  }

  private async logBalance() {
    try {
      const { data: config } = await supabase
        .from('trading_configs')
        .select('dry_run, config_data, poly_funder')
        .eq('user_id', this.user.id)
        .maybeSingle();

      const isDryRun = config?.dry_run ?? true;

      if (isDryRun) {
        const initialBalance = config?.config_data?.mode?.dry_run_initial_balance || 1000;
        this.log(`Dry Mode ON - Initial balance: $${initialBalance}`, 'info');
      } else {
        const funder = config?.poly_funder || config?.config_data?.credentials?.poly_funder;
        if (funder) {
          const balance = await PolymarketBalanceService.getBalanceByAddress(funder);
          this.log(`Live Mode - Balance: $${balance.totalBalance.toFixed(2)}`, 'success');
        } else {
          this.log('Live Mode - No wallet configured', 'error');
        }
      }
    } catch (error: any) {
      this.log(`Error loading balance: ${error.message}`, 'error');
    }
  }

  private async logBetSize() {
    const tradeSize = this.config.execution?.trade_size || MIN_BET_SIZE;

    if (tradeSize < MIN_BET_SIZE) {
      this.log(`WARNING: Bet size ${tradeSize} is below minimum $${MIN_BET_SIZE}. Updating to minimum.`, 'warning');
      this.config.execution = { ...this.config.execution, trade_size: MIN_BET_SIZE };
    }

    this.log(`Bet size set to: $${tradeSize}`, 'info');
  }

  private async runLoop() {
    let claimCheckCounter = 0;

    // Initial analysis phase
    if (this.isAnalyzing) {
      await this.performInitialAnalysis();
      this.isAnalyzing = false;
      this.log('Bot started - monitoring markets...', 'success');
    }

    while (this.isRunning) {
      try {
        await this.scanMarkets();
        await this.evaluatePositions();

        claimCheckCounter++;
        if (claimCheckCounter >= 60) {
          await this.checkAndAutoClaim();
          claimCheckCounter = 0;
        }

        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (error: any) {
        this.log(`ERROR: ${error.message}`, 'error');
        await this.logToDatabase('ERROR', `Trading loop error: ${error.message}`);
      }
    }
  }

  private async performInitialAnalysis() {
    try {
      // Always check for historical data updates
      const { data: historicalAnalysis } = await supabase
        .from('historical_analysis')
        .select('analysis_complete, last_updated')
        .eq('user_id', this.user.id)
        .maybeSingle();

      const shouldUpdate = !historicalAnalysis?.analysis_complete ||
        this.shouldUpdateHistoricalData(historicalAnalysis?.last_updated);

      if (shouldUpdate) {
        await this.performHistoricalAnalysis();
      } else {
        this.log('✓ Historical data is up to date', 'success');
      }

      this.log('Analyzing current markets...', 'info');

      // Generate mock markets
      this.markets = MarketDataService.generateMockMarkets();

      // Check if any markets are currently active
      let activeMarkets = 0;
      for (const market of this.markets) {
        const timeLeft = MarketDataService.calculateTimeLeft(market.endDate);
        if (timeLeft > 0) {
          activeMarkets++;

          const cryptoPrice = await MarketDataService.getCryptoPrice(market.asset);
          if (!cryptoPrice) continue;

          const pctChange = TradingEngine.calculatePctChange(cryptoPrice.price, market.targetPrice);

          // Use historical data for reversal probability if available
          const reversalProb = await this.calculateReversalProbabilityWithHistory(
            market.asset as Asset,
            market.marketType as Timeframe,
            cryptoPrice.price,
            market.targetPrice
          );

          this.log(
            `${market.asset} ${market.marketType} ${market.direction}: ` +
            `BUY ${market.direction === 'UP' ? market.outcomePrices[0] : market.outcomePrices[1]}¢, ` +
            `SELL ${market.direction === 'UP' ? market.outcomePrices[1] : market.outcomePrices[0]}¢, ` +
            `Reversal Prob: ${(reversalProb * 100).toFixed(1)}%, ` +
            `Time Left: ${Math.floor(timeLeft / 60)}h ${timeLeft % 60}m`,
            'info'
          );
        }
      }

      if (activeMarkets > 0) {
        this.log(`Found ${activeMarkets} active markets - will analyze for next round`, 'info');
        this.currentRoundActive = true;
      } else {
        this.log('No active markets - ready to trade', 'info');
        this.currentRoundActive = false;
      }
    } catch (error: any) {
      this.log(`Analysis error: ${error.message}`, 'error');
    }
  }

  private shouldUpdateHistoricalData(lastUpdated?: string): boolean {
    if (!lastUpdated) return true;

    const lastUpdate = new Date(lastUpdated);
    const daysSinceUpdate = (Date.now() - lastUpdate.getTime()) / (1000 * 60 * 60 * 24);

    // Update if more than 1 day has passed
    return daysSinceUpdate >= 1;
  }

  private async performHistoricalAnalysis() {
    this.log('=== STARTING HISTORICAL DATA ANALYSIS ===', 'success');
    this.log('Fetching real market data from CoinGecko API...', 'info');

    const daysToAnalyze = this.config.analysis?.days_to_analyze || 180;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - daysToAnalyze);

    this.log(`Analyzing data from ${startDate.toLocaleDateString()} to ${new Date().toLocaleDateString()}`, 'info');
    this.log(`Days to analyze: ${daysToAnalyze} (from config)`, 'info');
    this.log('Assets: BTC, ETH, SOL, XRP', 'info');
    this.log('Timeframes: 5m, 15m, 30m, 1h, 1d', 'info');
    this.log('Indicators: RSI, MACD, Bollinger Bands, EMA, SMA, Stochastic, ATR, OBV, ADX, CCI', 'info');

    try {
      await HistoricalDataService.performFullAnalysis(this.user.id, daysToAnalyze, (message) => {
        this.log(message, 'info');
      });

      this.log('=== HISTORICAL ANALYSIS COMPLETE ===', 'success');
      this.log('All market data and technical indicators saved to database', 'success');

      // Mark analysis as complete
      await supabase
        .from('historical_analysis')
        .upsert({
          user_id: this.user.id,
          analysis_complete: true,
          days_analyzed: daysToAnalyze,
          last_updated: new Date().toISOString(),
        });
    } catch (error: any) {
      this.log(`Historical analysis error: ${error.message}`, 'error');
      this.log('Continuing with default analysis...', 'warning');
    }
  }

  private async checkAndAutoClaim() {
    // Live claim execution is intentionally disabled in the client so private keys remain
    // server-vaulted and are never reintroduced into browser-side config state.
    return;
  }

  private async scanMarkets() {
    this.markets = MarketDataService.generateMockMarkets();

    for (const market of this.markets) {
      const cryptoPrice = await MarketDataService.getCryptoPrice(market.asset);
      if (!cryptoPrice) continue;

      const quartile = await MarketDataService.getVolumeQuartile(market.asset);
      const timeLeft = MarketDataService.calculateTimeLeft(market.endDate);
      const pctChange = TradingEngine.calculatePctChange(cryptoPrice.price, market.targetPrice);
      const reversalProb = TradingEngine.calculateReversalProbability(pctChange, timeLeft / 60);

      const marketData: MarketData = {
        marketId: market.id,
        asset: market.asset,
        marketType: market.marketType,
        direction: market.direction,
        currentPrice: market.outcomePrices[0],
        targetPrice: market.targetPrice,
        cryptoPrice: cryptoPrice.price,
        timeLeft,
        reversalProb,
        quartile,
        bestBid: market.outcomePrices[0] - 1,
        bestAsk: market.outcomePrices[0] + 1,
        midpoint: market.outcomePrices[0],
      };

      await this.evaluateMarket(marketData);
    }
  }

  private async evaluateMarket(market: MarketData) {
    if (!this.config.trading?.buy_triggers) return;

    const { shouldBuy, trigger } = TradingEngine.evaluateBuyTriggers(
      this.config.trading.buy_triggers,
      market
    );

    if (shouldBuy && trigger) {
      await this.executeBuy(market, trigger);
    }
  }

  private async executeBuy(market: MarketData, trigger: BuyTrigger) {
    // Skip if in current round and bot just started
    if (this.currentRoundActive) {
      return;
    }

    let tradeSize = this.config.execution?.trade_size || MIN_BET_SIZE;

    // Enforce minimum bet size
    if (tradeSize < MIN_BET_SIZE) {
      this.log(`Bet size ${tradeSize} below minimum. Adjusting to $${MIN_BET_SIZE}`, 'warning');
      tradeSize = MIN_BET_SIZE;
    }

    const buyExec = this.config.trading?.buy_execution;

    const price = TradingEngine.calculateOrderPrice(
      buyExec?.order_type || 'market',
      buyExec?.pricing_strategy || 'midpoint',
      market.bestBid,
      market.bestAsk,
      market.midpoint,
      buyExec?.slippage_cents || 0,
      true
    );

    const tradeAmount = (price / 100) * tradeSize;
    const fee = TradingEngine.calculateFee(tradeAmount);

    // Log opportunity found
    this.log(
      `Found opportunity: ${market.asset} in ${market.marketType} ${market.direction}`,
      'success'
    );
    this.log(`Buying at $${(price / 100).toFixed(2)} (${price}¢)`, 'info');

    const { data: trade, error } = await supabase
      .from('trades')
      .insert({
        user_id: this.user.id,
        market_id: market.marketId,
        asset: market.asset,
        market_type: market.marketType,
        direction: market.direction,
        entry_price: price,
        quantity: tradeSize,
        fee_paid: fee,
        status: 'OPEN',
        trigger_type: 'BUY',
        reversal_prob: market.reversalProb,
      })
      .select()
      .single();

    if (error) {
      this.log(`ERROR executing buy: ${error.message}`, 'error');
      return;
    }

    if (trade) {
      await supabase.from('positions').insert({
        user_id: this.user.id,
        trade_id: trade.id,
        market_id: market.marketId,
        asset: market.asset,
        market_type: market.marketType,
        direction: market.direction,
        quantity: tradeSize,
        entry_price: price,
        current_price: price,
        is_active: true,
      });

      await supabase.from('platform_fees').insert({
        user_id: this.user.id,
        trade_id: trade.id,
        fee_type: 'BUY',
        amount: fee,
      });

      this.log(
        `BUY EXECUTED: ${market.asset} ${market.marketType} ${market.direction} @ ${price}¢ | Fee: $${fee.toFixed(2)}`,
        'success'
      );

      // Update positions display
      await this.logPositionsUpdate();

      await this.logToDatabase('TRADE', `Buy executed: ${market.asset} ${market.direction}`, {
        market: market.marketId,
        price,
        quantity: tradeSize,
        fee,
      });
    }
  }

  private async logPositionsUpdate() {
    try {
      const { data: positions, count } = await supabase
        .from('positions')
        .select('*', { count: 'exact' })
        .eq('user_id', this.user.id)
        .eq('is_active', true);

      const { data: trades } = await supabase
        .from('trades')
        .select('profit_loss')
        .eq('user_id', this.user.id)
        .eq('status', 'CLOSED');

      let totalPnL = 0;
      if (trades) {
        totalPnL = trades.reduce((sum, t) => sum + (t.profit_loss || 0), 0);
      }

      this.log(`Active Positions: ${count || 0} | Total P/L: $${totalPnL.toFixed(2)}`, 'info');
    } catch (error: any) {
      this.log(`Error updating positions: ${error.message}`, 'error');
    }
  }

  private async evaluatePositions() {
    const { data: positions } = await supabase
      .from('positions')
      .select('*')
      .eq('user_id', this.user.id)
      .eq('is_active', true);

    if (!positions) return;

    for (const position of positions) {
      const market = this.markets.find(m => m.id === position.market_id);
      if (!market) continue;

      const cryptoPrice = await MarketDataService.getCryptoPrice(position.asset);
      if (!cryptoPrice) continue;

      const quartile = await MarketDataService.getVolumeQuartile(position.asset);
      const timeLeft = MarketDataService.calculateTimeLeft(market.endDate);
      const pctChange = TradingEngine.calculatePctChange(cryptoPrice.price, market.targetPrice);
      const reversalProb = TradingEngine.calculateReversalProbability(pctChange, timeLeft / 60);

      const marketData: MarketData = {
        marketId: market.id,
        asset: market.asset,
        marketType: market.marketType,
        direction: market.direction,
        currentPrice: market.outcomePrices[0],
        targetPrice: market.targetPrice,
        cryptoPrice: cryptoPrice.price,
        timeLeft,
        reversalProb,
        quartile,
        bestBid: market.outcomePrices[0] - 1,
        bestAsk: market.outcomePrices[0] + 1,
        midpoint: market.outcomePrices[0],
      };

      await this.evaluatePosition(marketData, position);
    }
  }

  private async evaluatePosition(market: MarketData, position: any) {
    if (!this.config.trading?.sell_triggers) return;

    const positionData: PositionData = {
      marketId: position.market_id,
      asset: position.asset,
      marketType: position.market_type,
      direction: position.direction,
      quantity: position.quantity,
      entryPrice: position.entry_price,
      currentPrice: market.currentPrice,
    };

    const { shouldSell, trigger } = TradingEngine.evaluateSellTriggers(
      this.config.trading.sell_triggers,
      market,
      positionData
    );

    if (shouldSell && trigger) {
      await this.executeSell(market, position);
    }
  }

  private async executeSell(market: MarketData, position: any) {
    const sellExec = this.config.trading?.sell_execution;

    const price = TradingEngine.calculateOrderPrice(
      sellExec?.order_type || 'market',
      sellExec?.pricing_strategy || 'cross_spread',
      market.bestBid,
      market.bestAsk,
      market.midpoint,
      sellExec?.slippage_cents || 0,
      false
    );

    const tradeAmount = (price / 100) * position.quantity;
    const fee = TradingEngine.calculateFee(tradeAmount);
    const profitLoss = TradingEngine.calculateProfitLoss(
      position.entry_price,
      price,
      position.quantity,
      position.entry_price * position.quantity * 0.005,
      fee
    );

    await supabase
      .from('trades')
      .update({
        exit_price: price,
        fee_paid: supabase.rpc('increment', { x: fee }),
        profit_loss: profitLoss,
        status: 'CLOSED',
        exit_time: new Date().toISOString(),
      })
      .eq('id', position.trade_id);

    await supabase
      .from('positions')
      .update({ is_active: false })
      .eq('id', position.id);

    await supabase.from('platform_fees').insert({
      user_id: this.user.id,
      trade_id: position.trade_id,
      fee_type: 'SELL',
      amount: fee,
    });

    const plColor = profitLoss >= 0 ? 'success' : 'error';
    this.log(
      `SELL EXECUTED: ${market.asset} ${market.marketType} @ ${price}¢ | P/L: $${profitLoss.toFixed(2)}`,
      plColor
    );

    // Update positions display
    await this.logPositionsUpdate();

    await this.logToDatabase('TRADE', `Sell executed: ${market.asset} ${market.direction}`, {
      market: market.marketId,
      price,
      profitLoss,
      fee,
    });
  }

  private async logToDatabase(level: string, message: string, metadata: any = {}) {
    await supabase.from('trading_logs').insert({
      user_id: this.user.id,
      log_level: level,
      message,
      metadata,
    });
  }

  static evaluateBuyTriggers(
    triggers: BuyTrigger[],
    market: MarketData
  ): { shouldBuy: boolean; trigger?: BuyTrigger } {
    for (const trigger of triggers) {
      if (this.evaluateBuyTrigger(trigger, market)) {
        return { shouldBuy: true, trigger };
      }
    }
    return { shouldBuy: false };
  }

  static evaluateBuyTrigger(trigger: BuyTrigger, market: MarketData): boolean {
    if (trigger.market_types && !trigger.market_types.includes(market.marketType)) {
      return false;
    }

    if (trigger.assets && !trigger.assets.includes(market.asset)) {
      return false;
    }

    if (trigger.time_left_min !== undefined && market.timeLeft < trigger.time_left_min) {
      return false;
    }

    if (trigger.time_left_max !== undefined && market.timeLeft > trigger.time_left_max) {
      return false;
    }

    if (trigger.rev_prob_max !== undefined && market.reversalProb > trigger.rev_prob_max) {
      return false;
    }

    if (trigger.rev_prob_min !== undefined && market.reversalProb < trigger.rev_prob_min) {
      return false;
    }

    if (trigger.price_max !== undefined && market.currentPrice > trigger.price_max) {
      return false;
    }

    if (trigger.price_min !== undefined && market.currentPrice < trigger.price_min) {
      return false;
    }

    const pctChange = this.calculatePctChange(market.cryptoPrice, market.targetPrice);

    if (trigger.pct_change_min !== undefined && Math.abs(pctChange) < trigger.pct_change_min) {
      return false;
    }

    if (trigger.pct_change_max !== undefined && Math.abs(pctChange) > trigger.pct_change_max) {
      return false;
    }

    if (trigger.quartiles && !trigger.quartiles.includes(market.quartile)) {
      return false;
    }

    if (trigger.require_price_above_target) {
      if (market.direction === 'UP' && market.cryptoPrice <= market.targetPrice) {
        return false;
      }
      if (market.direction === 'DOWN' && market.cryptoPrice >= market.targetPrice) {
        return false;
      }
    }

    if (trigger.require_price_vs_prob_margin) {
      const margin = 100 - market.currentPrice;
      const requiredMargin = market.reversalProb * 100;
      if (margin <= requiredMargin) {
        return false;
      }
    }

    return true;
  }

  static evaluateSellTriggers(
    triggers: SellTrigger[],
    market: MarketData,
    position: PositionData
  ): { shouldSell: boolean; trigger?: SellTrigger } {
    for (const trigger of triggers) {
      if (this.evaluateSellTrigger(trigger, market, position)) {
        return { shouldSell: true, trigger };
      }
    }
    return { shouldSell: false };
  }

  static evaluateSellTrigger(
    trigger: SellTrigger,
    market: MarketData,
    position: PositionData
  ): boolean {
    if (trigger.market_types && !trigger.market_types.includes(market.marketType)) {
      return false;
    }

    if (trigger.assets && !trigger.assets.includes(market.asset)) {
      return false;
    }

    if (trigger.time_left_min !== undefined && market.timeLeft < trigger.time_left_min) {
      return false;
    }

    if (trigger.time_left_max !== undefined && market.timeLeft > trigger.time_left_max) {
      return false;
    }

    if (trigger.rev_prob_max !== undefined && market.reversalProb > trigger.rev_prob_max) {
      return false;
    }

    if (trigger.rev_prob_min !== undefined && market.reversalProb < trigger.rev_prob_min) {
      return false;
    }

    if (trigger.quartiles && !trigger.quartiles.includes(market.quartile)) {
      return false;
    }

    if (trigger.require_price_below_target) {
      const priceIsBelowTarget = position.direction === 'UP'
        ? market.cryptoPrice < market.targetPrice
        : market.cryptoPrice > market.targetPrice;
      if (!priceIsBelowTarget) {
        return false;
      }
    }

    if (trigger.require_price_above_target) {
      const priceIsAboveTarget = position.direction === 'UP'
        ? market.cryptoPrice > market.targetPrice
        : market.cryptoPrice < market.targetPrice;
      if (!priceIsAboveTarget) {
        return false;
      }
    }

    const pctChange = ((market.currentPrice - position.entryPrice) / position.entryPrice) * 100;
    const centsChange = market.currentPrice - position.entryPrice;

    if (trigger.take_profit_pct !== undefined && pctChange >= trigger.take_profit_pct * 100) {
      return true;
    }

    if (trigger.take_profit_cents !== undefined && centsChange >= trigger.take_profit_cents) {
      return true;
    }

    if (trigger.stop_loss_pct !== undefined && pctChange <= -trigger.stop_loss_pct * 100) {
      return true;
    }

    if (trigger.stop_loss_cents !== undefined && centsChange <= -trigger.stop_loss_cents) {
      return true;
    }

    if (trigger.require_price_below_target || trigger.require_price_above_target) {
      return true;
    }

    return false;
  }

  static calculatePctChange(currentPrice: number, targetPrice: number): number {
    return ((currentPrice - targetPrice) / targetPrice) * 100;
  }

  async calculateReversalProbabilityWithHistory(
    asset: Asset,
    timeframe: Timeframe,
    currentPrice: number,
    targetPrice: number
  ): Promise<number> {
    try {
      const probability = await HistoricalDataService.calculateReversalProbability(
        this.user.id,
        asset,
        timeframe,
        currentPrice,
        targetPrice
      );
      return probability / 100; // Convert to 0-1 range
    } catch (error) {
      // Fallback to basic calculation
      const pctChange = TradingEngine.calculatePctChange(currentPrice, targetPrice);
      return TradingEngine.calculateReversalProbability(pctChange, 60);
    }
  }

  static calculateReversalProbability(
    pctChange: number,
    timeLeftMinutes: number
  ): number {
    const absChange = Math.abs(pctChange);

    if (timeLeftMinutes < 1) return 0.5;
    if (absChange < 0.01) return 0.5;

    const timeFactor = Math.exp(-timeLeftMinutes / 10);
    const changeFactor = 1 - Math.exp(-absChange);

    const baseProb = timeFactor * changeFactor;

    return Math.min(0.95, Math.max(0.01, baseProb));
  }

  static calculateOrderPrice(
    orderType: string,
    pricingStrategy: string,
    bestBid: number,
    bestAsk: number,
    midpoint: number,
    slippageCents: number,
    isBuy: boolean
  ): number {
    let basePrice: number;

    if (orderType === 'market') {
      basePrice = isBuy ? bestAsk : bestBid;
    } else {
      switch (pricingStrategy) {
        case 'midpoint':
          basePrice = midpoint;
          break;
        case 'best_price':
          basePrice = isBuy ? bestBid : bestAsk;
          break;
        case 'cross_spread':
          basePrice = isBuy ? bestAsk : bestBid;
          break;
        default:
          basePrice = midpoint;
      }
    }

    const finalPrice = isBuy ? basePrice + slippageCents : basePrice - slippageCents;
    return Math.max(0.01, Math.min(99.99, finalPrice));
  }

  static calculateFee(amount: number, feePercentage: number = 0.1): number {
    return (amount * feePercentage) / 100;
  }

  static calculateProfitLoss(
    entryPrice: number,
    exitPrice: number,
    quantity: number,
    entryFee: number,
    exitFee: number
  ): number {
    const grossProfit = (exitPrice - entryPrice) * quantity;
    const totalFees = entryFee + exitFee;
    return grossProfit - totalFees;
  }
}
