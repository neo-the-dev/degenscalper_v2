const CHANGENOW_API_KEY = import.meta.env.VITE_CHANGENOW_API_KEY;
const CHANGENOW_API_URL = 'https://api.changenow.io/v2';

const SOL_WALLET = import.meta.env.VITE_SOL_WALLET;
const POLY_WALLET = import.meta.env.VITE_POLY_WALLET;

const ANALYSIS_PRICE_SOL = 0.5;

export interface EstimateResponse {
  estimatedAmount: string;
  validUntil: string;
  transactionSpeedForecast: string;
  warningMessage?: string;
}

export interface ExchangeResponse {
  id: string;
  payinAddress: string;
  payoutAddress: string;
  fromCurrency: string;
  toCurrency: string;
  fromAmount: string;
  toAmount: string;
  flow: string;
  type: string;
  status: string;
  validUntil: string;
}

export interface TransactionStatus {
  id: string;
  status: string;
  fromCurrency: string;
  toCurrency: string;
  expectedAmountFrom: string;
  expectedAmountTo: string;
  amountFrom?: string;
  amountTo?: string;
  payinAddress: string;
  payoutAddress: string;
  createdAt: string;
  updatedAt: string;
}

export class ChangeNowService {
  static async getAvailableCurrencies(): Promise<string[]> {
    try {
      const response = await fetch(`${CHANGENOW_API_URL}/exchange/currencies?active=true&flow=standard`, {
        headers: {
          'x-changenow-api-key': CHANGENOW_API_KEY || '',
        },
      });

      if (!response.ok) {
        throw new Error('Failed to fetch currencies');
      }

      const data = await response.json();
      return data.map((c: any) => c.ticker.toUpperCase()).filter((c: string) =>
        ['BTC', 'ETH', 'SOL', 'USDC', 'USDT', 'MATIC', 'BNB', 'ADA', 'DOT', 'AVAX', 'LINK'].includes(c)
      );
    } catch (error) {
      console.error('Error fetching currencies:', error);
      return ['BTC', 'ETH', 'SOL', 'USDC', 'USDT'];
    }
  }

  static async getEstimate(fromCurrency: string, toCurrency: string, fromAmount: number): Promise<EstimateResponse | null> {
    try {
      const response = await fetch(
        `${CHANGENOW_API_URL}/exchange/estimated-amount?fromCurrency=${fromCurrency.toLowerCase()}&toCurrency=${toCurrency.toLowerCase()}&fromAmount=${fromAmount}&flow=standard&type=direct`,
        {
          headers: {
            'x-changenow-api-key': CHANGENOW_API_KEY || '',
          },
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to get estimate');
      }

      return await response.json();
    } catch (error) {
      console.error('Error getting estimate:', error);
      return null;
    }
  }

  static async createExchange(
    fromCurrency: string,
    toAmount: number = ANALYSIS_PRICE_SOL
  ): Promise<ExchangeResponse | null> {
    try {
      const isSolPayment = fromCurrency.toUpperCase() === 'SOL';
      const recipientWallet = isSolPayment ? SOL_WALLET : POLY_WALLET;
      const toCurrency = isSolPayment ? 'sol' : 'matic';

      const estimate = await this.getEstimate(
        fromCurrency.toLowerCase(),
        toCurrency,
        isSolPayment ? toAmount : 1
      );

      if (!estimate) {
        throw new Error('Failed to get estimate');
      }

      const body = {
        fromCurrency: fromCurrency.toLowerCase(),
        toCurrency: toCurrency,
        fromAmount: isSolPayment ? toAmount.toString() : estimate.estimatedAmount,
        toAmount: isSolPayment ? undefined : toAmount.toString(),
        address: recipientWallet,
        flow: 'standard',
        type: 'direct',
        refundAddress: '',
      };

      const response = await fetch(`${CHANGENOW_API_URL}/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-changenow-api-key': CHANGENOW_API_KEY || '',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to create exchange');
      }

      return await response.json();
    } catch (error) {
      console.error('Error creating exchange:', error);
      return null;
    }
  }

  static async getTransactionStatus(id: string): Promise<TransactionStatus | null> {
    try {
      const response = await fetch(`${CHANGENOW_API_URL}/exchange/by-id?id=${id}`, {
        headers: {
          'x-changenow-api-key': CHANGENOW_API_KEY || '',
        },
      });

      if (!response.ok) {
        throw new Error('Failed to get transaction status');
      }

      return await response.json();
    } catch (error) {
      console.error('Error getting transaction status:', error);
      return null;
    }
  }

  static isPaymentComplete(status: string): boolean {
    const completedStatuses = ['finished', 'confirming', 'exchanging', 'sending'];
    return completedStatuses.includes(status.toLowerCase());
  }

  static isPaymentWaiting(status: string): boolean {
    const waitingStatuses = ['waiting', 'new'];
    return waitingStatuses.includes(status.toLowerCase());
  }

  static isPaymentFailed(status: string): boolean {
    const failedStatuses = ['failed', 'refunded', 'expired'];
    return failedStatuses.includes(status.toLowerCase());
  }

  static getStatusColor(status: string): string {
    if (this.isPaymentComplete(status)) return 'green';
    if (this.isPaymentFailed(status)) return 'red';
    return 'yellow';
  }

  static getStatusMessage(status: string): string {
    const messages: Record<string, string> = {
      'waiting': 'Waiting for payment',
      'confirming': 'Payment received, confirming...',
      'exchanging': 'Exchange in progress...',
      'sending': 'Sending to recipient...',
      'finished': 'Payment completed!',
      'failed': 'Payment failed',
      'refunded': 'Payment refunded',
      'expired': 'Payment expired',
    };
    return messages[status.toLowerCase()] || status;
  }
}
