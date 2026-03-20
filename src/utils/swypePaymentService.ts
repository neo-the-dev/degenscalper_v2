import { supabase } from '../lib/supabase';

export interface AdminPaymentConfig {
  changenowApiKey: string;
  solWalletAddress: string;
  maticWalletAddress: string;
  analysisPriceUsd: number;
}

export interface PaymentTransaction {
  id: string;
  payinAddress: string;
  payinExtraId?: string;
  payoutAddress: string;
  fromCurrency: string;
  toCurrency: string;
  fromAmount?: number;
  toAmount?: number;
  status: 'waiting' | 'confirming' | 'exchanging' | 'sending' | 'finished' | 'failed' | 'refunded' | 'expired';
  payinHash?: string;
  payoutHash?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface UserTransaction {
  id: string;
  changenowTransactionId: string;
  fromCurrency: string;
  toCurrency: string;
  fromAmount: number;
  toAmount: number;
  paymentAddress: string;
  status: string;
  analysisUnlocked: boolean;
  createdAt: string;
}

export interface CryptoPrice {
  ticker: string;
  name: string;
  priceInUsd: number;
}

export class SwypePaymentService {
  private static API_URL = 'https://api.changenow.io/v2';
  private static adminConfig: AdminPaymentConfig | null = null;

  static async getAdminConfig(): Promise<AdminPaymentConfig | null> {
    if (this.adminConfig) return this.adminConfig;

    try {
      const { data, error } = await supabase
        .from('admin_payment_config')
        .select('*')
        .maybeSingle();

      if (error || !data) return null;

      this.adminConfig = {
        changenowApiKey: data.changenow_api_key,
        solWalletAddress: data.sol_wallet_address,
        maticWalletAddress: data.matic_wallet_address,
        analysisPriceUsd: parseFloat(data.analysis_price_usd || '40'),
      };

      return this.adminConfig;
    } catch (error) {
      console.error('Error fetching admin config:', error);
      return null;
    }
  }

  static async getCryptoPrices(): Promise<CryptoPrice[]> {
    const config = await this.getAdminConfig();
    if (!config) return this.getDefaultPrices();

    try {
      const response = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana,matic-network,bitcoin,ethereum&vs_currencies=usd', {
        headers: {
          'Accept': 'application/json',
        },
      });

      if (!response.ok) return this.getDefaultPrices();

      const data = await response.json();

      return [
        { ticker: 'SOL', name: 'Solana', priceInUsd: data.solana?.usd || 100 },
        { ticker: 'MATIC', name: 'Polygon', priceInUsd: data['matic-network']?.usd || 0.8 },
        { ticker: 'BTC', name: 'Bitcoin', priceInUsd: data.bitcoin?.usd || 50000 },
        { ticker: 'ETH', name: 'Ethereum', priceInUsd: data.ethereum?.usd || 3000 },
      ];
    } catch {
      return this.getDefaultPrices();
    }
  }

  private static getDefaultPrices(): CryptoPrice[] {
    return [
      { ticker: 'SOL', name: 'Solana', priceInUsd: 100 },
      { ticker: 'MATIC', name: 'Polygon', priceInUsd: 0.8 },
      { ticker: 'BTC', name: 'Bitcoin', priceInUsd: 50000 },
      { ticker: 'ETH', name: 'Ethereum', priceInUsd: 3000 },
    ];
  }

  static async calculateRequiredAmount(currency: string, usdPrice: number): Promise<number> {
    const prices = await this.getCryptoPrices();
    const cryptoPrice = prices.find(p => p.ticker === currency);
    if (!cryptoPrice) return 0;
    return usdPrice / cryptoPrice.priceInUsd;
  }

  static async createPayment(
    userId: string,
    fromCurrency: string
  ): Promise<{ transaction: PaymentTransaction; userTx: UserTransaction } | null> {
    const config = await this.getAdminConfig();
    if (!config) {
      throw new Error('Payment system not configured');
    }

    const toCurrency = fromCurrency === 'SOL' ? 'MATIC' : 'SOL';
    const toAddress = fromCurrency === 'SOL'
      ? config.maticWalletAddress
      : config.solWalletAddress;

    const fromAmount = await this.calculateRequiredAmount(fromCurrency, config.analysisPriceUsd);

    try {
      const response = await fetch(`${this.API_URL}/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-changenow-api-key': config.changenowApiKey,
        },
        body: JSON.stringify({
          fromCurrency: fromCurrency.toLowerCase(),
          toCurrency: toCurrency.toLowerCase(),
          fromAmount: fromAmount.toString(),
          address: toAddress,
          extraId: '',
          refundAddress: '',
          flow: 'standard',
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to create transaction');
      }

      const data = await response.json();

      const transaction: PaymentTransaction = {
        id: data.id,
        payinAddress: data.payinAddress,
        payinExtraId: data.payinExtraId,
        payoutAddress: data.payoutAddress,
        fromCurrency: data.fromCurrency.toUpperCase(),
        toCurrency: data.toCurrency.toUpperCase(),
        fromAmount: parseFloat(data.fromAmount),
        toAmount: data.toAmount ? parseFloat(data.toAmount) : undefined,
        status: data.status || 'waiting',
        createdAt: data.createdAt || new Date().toISOString(),
      };

      const { data: userTxData, error: txError } = await supabase
        .from('user_transactions')
        .insert({
          user_id: userId,
          changenow_transaction_id: transaction.id,
          from_currency: transaction.fromCurrency,
          to_currency: transaction.toCurrency,
          from_amount: transaction.fromAmount,
          to_amount: transaction.toAmount,
          payment_address: transaction.payinAddress,
          status: transaction.status,
          analysis_unlocked: false,
        })
        .select()
        .single();

      if (txError) throw txError;

      return {
        transaction,
        userTx: {
          id: userTxData.id,
          changenowTransactionId: userTxData.changenow_transaction_id,
          fromCurrency: userTxData.from_currency,
          toCurrency: userTxData.to_currency,
          fromAmount: parseFloat(userTxData.from_amount),
          toAmount: userTxData.to_amount ? parseFloat(userTxData.to_amount) : 0,
          paymentAddress: userTxData.payment_address,
          status: userTxData.status,
          analysisUnlocked: userTxData.analysis_unlocked,
          createdAt: userTxData.created_at,
        },
      };
    } catch (error: any) {
      throw new Error(`Payment error: ${error.message}`);
    }
  }

  static async checkTransactionStatus(transactionId: string): Promise<PaymentTransaction | null> {
    const config = await this.getAdminConfig();
    if (!config) return null;

    try {
      const response = await fetch(`${this.API_URL}/exchange/by-id?id=${transactionId}`, {
        headers: {
          'x-changenow-api-key': config.changenowApiKey,
        },
      });

      if (!response.ok) return null;

      const data = await response.json();

      return {
        id: data.id,
        payinAddress: data.payinAddress,
        payinExtraId: data.payinExtraId,
        payoutAddress: data.payoutAddress,
        fromCurrency: data.fromCurrency.toUpperCase(),
        toCurrency: data.toCurrency.toUpperCase(),
        fromAmount: data.fromAmount ? parseFloat(data.fromAmount) : undefined,
        toAmount: data.toAmount ? parseFloat(data.toAmount) : undefined,
        status: data.status,
        payinHash: data.payinHash,
        payoutHash: data.payoutHash,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      };
    } catch (error) {
      console.error('Error checking transaction:', error);
      return null;
    }
  }

  static async updateUserTransaction(userId: string, transactionId: string): Promise<boolean> {
    const txStatus = await this.checkTransactionStatus(transactionId);
    if (!txStatus) return false;

    const unlocked = txStatus.status === 'finished';

    const { error } = await supabase
      .from('user_transactions')
      .update({
        status: txStatus.status,
        to_amount: txStatus.toAmount,
        analysis_unlocked: unlocked,
        updated_at: new Date().toISOString(),
      })
      .eq('changenow_transaction_id', transactionId)
      .eq('user_id', userId);

    return !error && unlocked;
  }

  static async hasUserPaid(userId: string): Promise<boolean> {
    const { data, error } = await supabase
      .from('user_transactions')
      .select('analysis_unlocked')
      .eq('user_id', userId)
      .eq('analysis_unlocked', true)
      .maybeSingle();

    return !error && data !== null;
  }

  static async getUserActiveTransaction(userId: string): Promise<UserTransaction | null> {
    const { data, error } = await supabase
      .from('user_transactions')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['waiting', 'confirming', 'exchanging', 'sending'])
      .order('created_at', { ascending: false })
      .maybeSingle();

    if (error || !data) return null;

    return {
      id: data.id,
      changenowTransactionId: data.changenow_transaction_id,
      fromCurrency: data.from_currency,
      toCurrency: data.to_currency,
      fromAmount: parseFloat(data.from_amount),
      toAmount: data.to_amount ? parseFloat(data.to_amount) : 0,
      paymentAddress: data.payment_address,
      status: data.status,
      analysisUnlocked: data.analysis_unlocked,
      createdAt: data.created_at,
    };
  }

  static generateQRCode(address: string, amount?: number, currency?: string): string {
    let uri = address;
    if (currency && amount) {
      uri = `${currency.toLowerCase()}:${address}?amount=${amount}`;
    }
    return `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(uri)}`;
  }

  static getStatusColor(status: string): string {
    switch (status) {
      case 'waiting':
        return 'text-yellow-500';
      case 'confirming':
      case 'exchanging':
      case 'sending':
        return 'text-blue-400';
      case 'finished':
        return 'text-green-500';
      case 'failed':
      case 'refunded':
      case 'expired':
        return 'text-red-500';
      default:
        return 'text-white/50';
    }
  }

  static getStatusMessage(status: string): string {
    switch (status) {
      case 'waiting':
        return 'WAITING FOR PAYMENT';
      case 'confirming':
        return 'CONFIRMING ON BLOCKCHAIN';
      case 'exchanging':
        return 'PROCESSING EXCHANGE';
      case 'sending':
        return 'SENDING TO WALLET';
      case 'finished':
        return 'PAYMENT COMPLETED';
      case 'failed':
        return 'TRANSACTION FAILED';
      case 'refunded':
        return 'TRANSACTION REFUNDED';
      case 'expired':
        return 'TRANSACTION EXPIRED';
      default:
        return 'PROCESSING';
    }
  }
}
