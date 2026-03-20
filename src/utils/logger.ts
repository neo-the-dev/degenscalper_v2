import { supabase } from '../lib/supabase';

type LogLevel = 'INFO' | 'ERROR' | 'WARNING' | 'TRADE';

export class Logger {
  static async log(
    userId: string,
    level: LogLevel,
    message: string,
    metadata?: any
  ): Promise<void> {
    try {
      const logType = level.toLowerCase();
      await supabase.from('bot_logs').insert({
        user_id: userId,
        log_type: logType,
        message,
        metadata: metadata || {},
      });

      console.log(`[${level}] ${message}`, metadata);
    } catch (error) {
      console.error('Failed to write log:', error);
    }
  }

  static async info(userId: string, message: string, metadata?: any): Promise<void> {
    return this.log(userId, 'INFO', message, metadata);
  }

  static async error(userId: string, message: string, error?: any, metadata?: any): Promise<void> {
    const errorDetails = error ? {
      errorMessage: error.message || String(error),
      errorStack: error.stack,
      ...metadata,
    } : metadata;

    return this.log(userId, 'ERROR', message, errorDetails);
  }

  static async warning(userId: string, message: string, metadata?: any): Promise<void> {
    return this.log(userId, 'WARNING', message, metadata);
  }

  static async trade(userId: string, message: string, metadata?: any): Promise<void> {
    return this.log(userId, 'TRADE', message, metadata);
  }

  static async tradingEngineStarted(userId: string, isDryMode: boolean, balance: number): Promise<void> {
    const mode = isDryMode ? 'Dry Mode' : 'Live Trading';
    return this.info(
      userId,
      `Trading engine started - ${mode} - Balance: $${balance.toFixed(2)}`,
      { isDryMode, balance }
    );
  }

  static async tradingEngineStopped(userId: string, sessionStats?: any): Promise<void> {
    return this.info(
      userId,
      'Trading engine stopped',
      sessionStats
    );
  }

  static async configSaved(userId: string): Promise<void> {
    return this.info(userId, 'Configuration file saved successfully');
  }

  static async modeSwitch(userId: string, fromDry: boolean, toDry: boolean, balance: number): Promise<void> {
    const mode = toDry ? `Dry Mode - Balance: $${balance.toFixed(2)}` : `Live Trading - Balance: $${balance.toFixed(2)}`;
    return this.info(
      userId,
      `Switched to ${mode}`,
      { fromDry, toDry, balance }
    );
  }

  static async insufficientFunds(userId: string, required: number, available: number): Promise<void> {
    return this.error(
      userId,
      `Insufficient funds - Required: $${required.toFixed(2)}, Available: $${available.toFixed(2)}`,
      null,
      { required, available }
    );
  }

  static async noFunderWallet(userId: string): Promise<void> {
    return this.error(
      userId,
      'No funder wallet configured - Please generate a secure wallet and set the funder address in your configuration'
    );
  }

  static async noConfigFile(userId: string): Promise<void> {
    return this.error(
      userId,
      'No configuration file found - Please upload a config file in the CONFIG tab'
    );
  }

  static async lowBalance(userId: string, balance: number, threshold: number): Promise<void> {
    return this.warning(
      userId,
      `Balance is getting low - Current: $${balance.toFixed(2)}, Threshold: $${threshold.toFixed(2)}`,
      { balance, threshold }
    );
  }

  static async highBetSize(userId: string, betSize: number, balance: number, percentage: number): Promise<void> {
    return this.warning(
      userId,
      `High bet size compared to capital - Bet: $${betSize.toFixed(2)} (${percentage.toFixed(1)}% of balance)`,
      { betSize, balance, percentage }
    );
  }

  static async orderFilled(
    userId: string,
    asset: string,
    direction: string,
    price: number,
    quantity: number,
    invested: number
  ): Promise<void> {
    return this.trade(
      userId,
      `Order filled: BUY ${asset} ${direction} @ ${price}¢ - ${quantity.toFixed(2)} shares - Invested: $${invested.toFixed(2)}`,
      { asset, direction, price, quantity, invested, action: 'BUY' }
    );
  }

  static async orderClosed(
    userId: string,
    asset: string,
    direction: string,
    exitPrice: number,
    quantity: number,
    profitLoss: number,
    profitPercent: number
  ): Promise<void> {
    const plPrefix = profitLoss >= 0 ? '+' : '';
    return this.trade(
      userId,
      `Order closed: SELL ${asset} ${direction} @ ${exitPrice}¢ - P/L: ${plPrefix}$${profitLoss.toFixed(2)} (${plPrefix}${profitPercent.toFixed(2)}%)`,
      { asset, direction, exitPrice, quantity, profitLoss, profitPercent, action: 'SELL' }
    );
  }

  static async stopLoss(
    userId: string,
    asset: string,
    direction: string,
    stopPrice: number,
    loss: number
  ): Promise<void> {
    return this.trade(
      userId,
      `Stop loss triggered: ${asset} ${direction} @ ${stopPrice}¢ - Loss: -$${Math.abs(loss).toFixed(2)}`,
      { asset, direction, stopPrice, loss, action: 'STOP_LOSS' }
    );
  }

  static async takeProfit(
    userId: string,
    asset: string,
    direction: string,
    exitPrice: number,
    profit: number
  ): Promise<void> {
    return this.trade(
      userId,
      `Take profit triggered: ${asset} ${direction} @ ${exitPrice}¢ - Profit: +$${profit.toFixed(2)}`,
      { asset, direction, exitPrice, profit, action: 'TAKE_PROFIT' }
    );
  }
}
