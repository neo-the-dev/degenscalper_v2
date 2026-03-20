import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunction } from './supabaseEdge';

interface TradeOrder {
  userId: string;
  marketId: string;
  tokenId: string;
  asset: string;
  marketType: string;
  direction: 'UP' | 'DOWN';
  side: 'BUY' | 'SELL';
  price: number;
  size: number;
  isDryRun: boolean;
  assetPrice?: number | null;
  reversalProb?: number | null;
  timeLeft?: number | null;
}

interface TradeResult {
  success: boolean;
  orderId?: string;
  executedPrice?: number;
  executedSize?: number;
  error?: string;
}

interface PositionInfo {
  id: string;
  marketId: string;
  asset: string;
  marketType: string;
  direction: string;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnL: number;
}

const POLYMARKET_EXCHANGE = '0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e';
const USDC_ADDRESS = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const MODELED_FEE_PERCENTAGE = 0.001;
const APPLIED_FEE_STATUSES = ['transferred', 'simulated'];

function calculateModeledFee(baseAmount: number): number {
  if (!Number.isFinite(baseAmount) || baseAmount <= 0) return 0;
  return Math.round(baseAmount * MODELED_FEE_PERCENTAGE * 1_000_000) / 1_000_000;
}

async function loadAppliedBuyFees(userId: string, positionIds: string[]): Promise<Map<string, number>> {
  if (positionIds.length === 0) {
    return new Map();
  }

  const { data: fees } = await supabase
    .from('trading_fees')
    .select('position_id, fee_amount')
    .eq('user_id', userId)
    .eq('fee_type', 'buy')
    .in('status', APPLIED_FEE_STATUSES)
    .in('position_id', positionIds);

  const feeByPosition = new Map<string, number>();
  for (const fee of fees || []) {
    const positionId = String(fee.position_id || '');
    if (!positionId) continue;
    feeByPosition.set(positionId, (feeByPosition.get(positionId) || 0) + Number(fee.fee_amount || 0));
  }

  return feeByPosition;
}

export class TradeExecutionService {
  static async executeBuy(order: TradeOrder): Promise<TradeResult> {
    if (order.isDryRun) {
      return this.executeDryRunBuy(order);
    }
    return this.executeLiveBuy(order);
  }

  static async executeSell(order: TradeOrder): Promise<TradeResult> {
    if (order.isDryRun) {
      return this.executeDryRunSell(order);
    }
    return this.executeLiveSell(order);
  }

  private static async executeDryRunBuy(order: TradeOrder): Promise<TradeResult> {
    try {
      const orderId = `dry_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const invested = (order.price / 100) * order.size;
      const buyFee = calculateModeledFee(invested);

      const { data: config } = await supabase
        .from('trading_configs')
        .select('config_data')
        .eq('user_id', order.userId)
        .maybeSingle();

      const currentBalance = config?.config_data?.mode?.current_dry_balance ??
        config?.config_data?.mode?.dry_run_initial_balance ?? 1000;

      if (invested + buyFee > currentBalance) {
        return {
          success: false,
          error: `Insufficient paper balance. Required: $${(invested + buyFee).toFixed(2)} including fees, Available: $${currentBalance.toFixed(2)}`
        };
      }

      const { data: position, error: posError } = await supabase
        .from('positions')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          quantity: order.size,
          entry_price: order.price,
          current_price: order.price,
          entry_asset_price: order.assetPrice ?? null,
          entry_reversal_prob: order.reversalProb ?? null,
          entry_time_left: order.timeLeft ?? null,
          is_active: true,
          is_dry_run: true,
          order_id: orderId,
        })
        .select()
        .single();

      if (posError) {
        return { success: false, error: posError.message };
      }

      const { data: trade, error: tradeError } = await supabase
        .from('trades')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          position_id: position.id,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          side: 'BUY',
          price: order.price,
          quantity: order.size,
          status: 'FILLED',
          is_dry_run: true,
          fee_paid: buyFee,
          order_id: orderId,
          reversal_prob: order.reversalProb ?? null,
        })
        .select()
        .single();

      if (tradeError) {
        return { success: false, error: tradeError.message };
      }

      await supabase
        .from('trading_fees')
        .insert({
          user_id: order.userId,
          trade_id: trade.id,
          position_id: position.id,
          fee_type: 'buy',
          fee_amount: buyFee,
          fee_percentage: MODELED_FEE_PERCENTAGE,
          base_amount: invested,
          is_dry_run: true,
          runtime_mode: 'dry_run',
          status: 'simulated',
        });

      const newBalance = currentBalance - invested - buyFee;
      await supabase
        .from('trading_configs')
        .update({
          config_data: {
            ...config?.config_data,
            mode: {
              ...config?.config_data?.mode,
              current_dry_balance: newBalance
            }
          }
        })
        .eq('user_id', order.userId);

      return {
        success: true,
        orderId,
        executedPrice: order.price,
        executedSize: order.size
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  private static async executeDryRunSell(order: TradeOrder): Promise<TradeResult> {
    try {
      const orderId = `dry_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      const { data: position, error: posError } = await supabase
        .from('positions')
        .select('*')
        .eq('user_id', order.userId)
        .eq('market_id', order.marketId)
        .eq('is_active', true)
        .maybeSingle();

      if (posError || !position) {
        return { success: false, error: 'No active position found for this market' };
      }

      const entryValue = (position.entry_price / 100) * position.quantity;
      const exitValue = (order.price / 100) * position.quantity;
      const buyFees = await loadAppliedBuyFees(order.userId, [position.id]);
      const buyFee = buyFees.get(position.id) || calculateModeledFee(entryValue);
      const sellFee = calculateModeledFee(exitValue);
      const profitLoss = exitValue - entryValue - buyFee - sellFee;

      await supabase
        .from('positions')
        .update({
          is_active: false,
          exit_price: order.price,
          profit_loss: profitLoss,
          closed_at: new Date().toISOString(),
          exit_asset_price: order.assetPrice ?? null,
          exit_reversal_prob: order.reversalProb ?? null,
        })
        .eq('id', position.id);

      await supabase
        .from('trades')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          position_id: position.id,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          side: 'SELL',
          price: order.price,
          quantity: position.quantity,
          profit_loss: profitLoss,
          fee_paid: buyFee + sellFee,
          status: 'FILLED',
          is_dry_run: true,
          order_id: orderId,
          reversal_prob: order.reversalProb ?? null,
        });

      await supabase
        .from('trading_fees')
        .insert({
          user_id: order.userId,
          position_id: position.id,
          fee_type: 'sell',
          fee_amount: sellFee,
          fee_percentage: MODELED_FEE_PERCENTAGE,
          base_amount: exitValue,
          is_dry_run: true,
          runtime_mode: 'dry_run',
          status: 'simulated',
        });

      const { data: config } = await supabase
        .from('trading_configs')
        .select('config_data')
        .eq('user_id', order.userId)
        .maybeSingle();

      const currentBalance = config?.config_data?.mode?.current_dry_balance ??
        config?.config_data?.mode?.dry_run_initial_balance ?? 1000;

      const newBalance = currentBalance + exitValue - sellFee;
      await supabase
        .from('trading_configs')
        .update({
          config_data: {
            ...config?.config_data,
            mode: {
              ...config?.config_data?.mode,
              current_dry_balance: newBalance
            }
          }
        })
        .eq('user_id', order.userId);

      return {
        success: true,
        orderId,
        executedPrice: order.price,
        executedSize: position.quantity
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  private static async executeLiveBuy(order: TradeOrder): Promise<TradeResult> {
    try {
      const { data: config } = await supabase
        .from('trading_configs')
        .select('config_data, poly_funder')
        .eq('user_id', order.userId)
        .maybeSingle();

      if (!config?.poly_funder) {
        return { success: false, error: 'No funder wallet address configured' };
      }

      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/trading-bot`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'place_order',
          order: {
            tokenId: order.tokenId,
            side: 'BUY',
            price: order.price / 100,
            size: order.size,
            funder: config.poly_funder,
          },
          userId: order.userId,
        }),
      });

      const result = await response.json();

      if (!result.success) {
        return { success: false, error: result.error || 'Order placement failed' };
      }

      const { data: position } = await supabase
        .from('positions')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          quantity: order.size,
          entry_price: order.price,
          current_price: order.price,
          entry_asset_price: order.assetPrice ?? null,
          entry_reversal_prob: order.reversalProb ?? null,
          entry_time_left: order.timeLeft ?? null,
          is_active: true,
          is_dry_run: false,
          order_id: result.orderId,
        })
        .select()
        .single();

      await supabase
        .from('trades')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          position_id: position?.id,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          side: 'BUY',
          price: order.price,
          quantity: order.size,
          status: 'FILLED',
          is_dry_run: false,
          order_id: result.orderId,
          reversal_prob: order.reversalProb ?? null,
        });

      return {
        success: true,
        orderId: result.orderId,
        executedPrice: order.price,
        executedSize: order.size
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  private static async executeLiveSell(order: TradeOrder): Promise<TradeResult> {
    try {
      const { data: position } = await supabase
        .from('positions')
        .select('*')
        .eq('user_id', order.userId)
        .eq('market_id', order.marketId)
        .eq('is_active', true)
        .maybeSingle();

      if (!position) {
        return { success: false, error: 'No active position found' };
      }

      const { data: config } = await supabase
        .from('trading_configs')
        .select('poly_funder')
        .eq('user_id', order.userId)
        .maybeSingle();

      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/trading-bot`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'place_order',
          order: {
            tokenId: order.tokenId,
            side: 'SELL',
            price: order.price / 100,
            size: position.quantity,
            funder: config?.poly_funder,
          },
          userId: order.userId,
        }),
      });

      const result = await response.json();

      if (!result.success) {
        return { success: false, error: result.error || 'Sell order failed' };
      }

      const entryValue = (position.entry_price / 100) * position.quantity;
      const exitValue = (order.price / 100) * position.quantity;
      const buyFees = await loadAppliedBuyFees(order.userId, [position.id]);
      const buyFee = buyFees.get(position.id) || 0;
      const sellFee = calculateModeledFee(exitValue);
      const profitLoss = exitValue - entryValue - buyFee - sellFee;

      await supabase
        .from('positions')
        .update({
          is_active: false,
          exit_price: order.price,
          profit_loss: profitLoss,
          closed_at: new Date().toISOString(),
          exit_asset_price: order.assetPrice ?? null,
          exit_reversal_prob: order.reversalProb ?? null,
        })
        .eq('id', position.id);

      await supabase
        .from('trades')
        .insert({
          user_id: order.userId,
          market_id: order.marketId,
          position_id: position.id,
          asset: order.asset,
          market_type: order.marketType,
          direction: order.direction,
          side: 'SELL',
          price: order.price,
          quantity: position.quantity,
          profit_loss: profitLoss,
          fee_paid: buyFee + sellFee,
          status: 'FILLED',
          is_dry_run: false,
          order_id: result.orderId,
          reversal_prob: order.reversalProb ?? null,
        });

      return {
        success: true,
        orderId: result.orderId,
        executedPrice: order.price,
        executedSize: position.quantity
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  static async getActivePositions(userId: string): Promise<PositionInfo[]> {
    const { data: positions } = await supabase
      .from('positions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('created_at', { ascending: false });

    if (!positions) return [];

    const buyFees = await loadAppliedBuyFees(
      userId,
      positions
        .map((position) => position.id)
        .filter((positionId): positionId is string => typeof positionId === 'string' && positionId.length > 0),
    );

    return positions.map(pos => ({
      id: pos.id,
      marketId: pos.market_id,
      asset: pos.asset,
      marketType: pos.market_type,
      direction: pos.direction,
      quantity: pos.quantity,
      entryPrice: pos.entry_price,
      currentPrice: pos.current_price,
      unrealizedPnL: ((pos.current_price - pos.entry_price) / 100) * pos.quantity - (buyFees.get(pos.id) || 0)
    }));
  }

  static async updatePositionPrices(userId: string, marketPrices: Map<string, number>): Promise<void> {
    const { data: positions } = await supabase
      .from('positions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true);

    if (!positions) return;

    for (const position of positions) {
      const currentPrice = marketPrices.get(position.market_id);
      if (currentPrice !== undefined) {
        await supabase
          .from('positions')
          .update({ current_price: currentPrice })
          .eq('id', position.id);
      }
    }
  }

  static async claimWinnings(userId: string, marketId: string): Promise<{ success: boolean; amount?: number; error?: string }> {
    try {
      const result = await callAuthenticatedEdgeFunction<{
        success: boolean;
        claimed_amount: number;
        fee_amount: number;
      }>({
        functionName: 'trading-worker',
        body: {
          action: 'claim',
          user_id: userId,
          condition_id: marketId,
        },
      });

      return {
        success: Boolean(result.success),
        amount: Math.max(0, Number(result.claimed_amount || 0) - Number(result.fee_amount || 0)),
      };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message || 'Failed to claim winnings.',
      };
    }
  }
}
