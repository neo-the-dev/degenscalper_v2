import { supabase } from '../lib/supabase';

export interface Currency {
  ticker: string;
  name: string;
  network?: string;
}

export interface ExchangeAmount {
  estimatedAmount: number;
  transactionSpeedForecast?: string;
  networkFee?: number;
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

export interface PaymentConfig {
  changenowApiKey: string;
  solWalletAddress: string;
  polyWalletAddress: string;
}

export class ChangeNowPaymentService {
  private static API_URL = 'https://api.changenow.io/v2';
  private static apiKey: string = '';

  static async getPaymentConfig(userId: string): Promise<PaymentConfig | null> {
    const { data, error } = await supabase
      .from('payment_config')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error || !data) return null;

    return {
      changenowApiKey: data.changenow_api_key || '',
      solWalletAddress: data.sol_wallet_address || '',
      polyWalletAddress: data.poly_wallet_address || '',
    };
  }

  static async savePaymentConfig(userId: string, config: PaymentConfig): Promise<void> {
    const { error } = await supabase
      .from('payment_config')
      .upsert({
        user_id: userId,
        changenow_api_key: config.changenowApiKey,
        sol_wallet_address: config.solWalletAddress,
        poly_wallet_address: config.polyWalletAddress,
        updated_at: new Date().toISOString(),
      });

    if (error) throw error;
  }

  static setApiKey(apiKey: string) {
    this.apiKey = apiKey;
  }

  static async getAvailableCurrencies(): Promise<Currency[]> {
    try {
      if (!this.apiKey) {
        return this.getDefaultCurrencies();
      }

      const response = await fetch(`${this.API_URL}/exchange/currencies?active=true`, {
        headers: {
          'x-changenow-api-key': this.apiKey,
        },
      });

      if (!response.ok) {
        return this.getDefaultCurrencies();
      }

      const data = await response.json();
      return data.map((currency: any) => ({
        ticker: currency.ticker.toUpperCase(),
        name: currency.name,
        network: currency.network,
      }));
    } catch {
      return this.getDefaultCurrencies();
    }
  }

  private static getDefaultCurrencies(): Currency[] {
    return [
      { ticker: 'BTC', name: 'Bitcoin' },
      { ticker: 'ETH', name: 'Ethereum' },
      { ticker: 'USDC', name: 'USD Coin' },
      { ticker: 'USDT', name: 'Tether' },
      { ticker: 'SOL', name: 'Solana' },
      { ticker: 'MATIC', name: 'Polygon' },
      { ticker: 'BNB', name: 'BNB' },
      { ticker: 'XRP', name: 'Ripple' },
      { ticker: 'ADA', name: 'Cardano' },
      { ticker: 'DOT', name: 'Polkadot' },
    ];
  }

  static async getEstimatedAmount(
    fromCurrency: string,
    toCurrency: string,
    amount: number
  ): Promise<ExchangeAmount | null> {
    try {
      if (!this.apiKey) {
        return {
          estimatedAmount: amount * 0.98,
          transactionSpeedForecast: '10-30 minutes',
        };
      }

      const response = await fetch(
        `${this.API_URL}/exchange/estimated-amount?fromCurrency=${fromCurrency}&toCurrency=${toCurrency}&fromAmount=${amount}&type=direct`,
        {
          headers: {
            'x-changenow-api-key': this.apiKey,
          },
        }
      );

      if (!response.ok) {
        return {
          estimatedAmount: amount * 0.98,
          transactionSpeedForecast: '10-30 minutes',
        };
      }

      const data = await response.json();
      return {
        estimatedAmount: parseFloat(data.toAmount || data.estimatedAmount),
        transactionSpeedForecast: data.transactionSpeedForecast,
        networkFee: parseFloat(data.networkFee || 0),
      };
    } catch {
      return {
        estimatedAmount: amount * 0.98,
        transactionSpeedForecast: '10-30 minutes',
      };
    }
  }

  static async createTransaction(
    fromCurrency: string,
    toCurrency: string,
    toAddress: string,
    fromAmount: number,
    refundAddress?: string
  ): Promise<PaymentTransaction> {
    if (!this.apiKey) {
      throw new Error('ChangeNOW API key not configured. Please set up payment configuration first.');
    }

    try {
      const response = await fetch(`${this.API_URL}/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-changenow-api-key': this.apiKey,
        },
        body: JSON.stringify({
          fromCurrency: fromCurrency.toLowerCase(),
          toCurrency: toCurrency.toLowerCase(),
          fromAmount: fromAmount.toString(),
          address: toAddress,
          extraId: '',
          refundAddress: refundAddress || '',
          flow: 'standard',
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to create transaction');
      }

      const data = await response.json();

      return {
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
    } catch (error: any) {
      throw new Error(`ChangeNOW error: ${error.message}`);
    }
  }

  static async getTransactionStatus(transactionId: string): Promise<PaymentTransaction> {
    if (!this.apiKey) {
      throw new Error('ChangeNOW API key not configured');
    }

    try {
      const response = await fetch(`${this.API_URL}/exchange/by-id?id=${transactionId}`, {
        headers: {
          'x-changenow-api-key': this.apiKey,
        },
      });

      if (!response.ok) {
        throw new Error('Failed to fetch transaction status');
      }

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
    } catch (error: any) {
      throw new Error(`Failed to get transaction status: ${error.message}`);
    }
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
        return 'text-yellow-400';
      case 'confirming':
      case 'exchanging':
      case 'sending':
        return 'text-blue-400';
      case 'finished':
        return 'text-green-400';
      case 'failed':
      case 'refunded':
      case 'expired':
        return 'text-red-400';
      default:
        return 'text-gray-400';
    }
  }

  static getStatusMessage(status: string): string {
    switch (status) {
      case 'waiting':
        return 'Waiting for payment...';
      case 'confirming':
        return 'Confirming payment on blockchain...';
      case 'exchanging':
        return 'Exchanging currencies...';
      case 'sending':
        return 'Sending to your wallet...';
      case 'finished':
        return 'Payment completed successfully!';
      case 'failed':
        return 'Transaction failed';
      case 'refunded':
        return 'Transaction refunded';
      case 'expired':
        return 'Transaction expired';
      default:
        return 'Processing...';
    }
  }
}
