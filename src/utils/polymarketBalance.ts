import { Wallet, JsonRpcProvider, Contract, keccak256, getCreate2Address, solidityPacked } from 'ethers';
import { callAuthenticatedEdgeFunction, callAuthenticatedEdgeFunctionRaw } from './supabaseEdge';

const POLYGON_RPC_ENDPOINTS = [
  'https://polygon.drpc.org',
  'https://rpc.ankr.com/polygon',
  'https://polygon-rpc.com',
  'https://rpc-mainnet.maticvigil.com',
  'https://polygon-bor.publicnode.com',
];

const USDC_CONTRACT = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174';
const CTF_EXCHANGE = '0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e';
const USDC_DECIMALS = 6;

const PROXY_FACTORY = '0xaacfdc2c01609bc5419daadc47090b5ef212edde';
const PROXY_INIT_CODE_HASH = '0x40770d30d820cf86052c1e8ea2da89f0ce13c1fadbe82c464c4f87cc896b3dc8';

const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
];

export interface PolymarketBalance {
  totalBalance: number;
  availableBalance: number;
  lockedInPositions: number;
  unclaimedWinnings: number;
  lastUpdated: number;
}

export interface ClaimablePosition {
  marketId: string;
  asset: string;
  marketType: string;
  direction: string;
  amount: number;
  outcome: 'WON' | 'LOST';
}

interface AuthenticatedBalanceResponse {
  totalBalance: number;
  availableBalance: number;
  lockedInPositions: number;
  unclaimedWinnings?: number;
  funderAddress?: string;
  error?: string;
}

export class PolymarketBalanceService {
  private static balanceCache: Map<string, PolymarketBalance> = new Map();
  private static cacheTimes: Map<string, number> = new Map();
  private static cacheExpiry: number = 10000;
  
  private static getCacheKey(address: string, userId?: string): string {
    return `${userId || 'anon'}:${address.toLowerCase()}`;
  }

  static deriveProxyWalletAddress(eoaAddress: string): string {
    try {
      const salt = keccak256(solidityPacked(['address'], [eoaAddress]));

      const proxyAddress = getCreate2Address(
        PROXY_FACTORY,
        salt,
        PROXY_INIT_CODE_HASH
      );

      console.log('Derived proxy wallet:', proxyAddress, 'from EOA:', eoaAddress);
      return proxyAddress;
    } catch (error) {
      console.error('Failed to derive proxy wallet:', error);
      return eoaAddress;
    }
  }

  static async getBalance(privateKey: string): Promise<PolymarketBalance> {
    const now = Date.now();

    let address = '';
    try {
      const wallet = new Wallet(privateKey);
      address = wallet.address;
    } catch (error) {
      console.error('Failed to fetch Polymarket balance:', error);
      throw error;
    }

    const cacheKey = this.getCacheKey(address);
    const cached = this.balanceCache.get(cacheKey);
    const cacheTime = this.cacheTimes.get(cacheKey) || 0;

    if (cached && now - cacheTime < this.cacheExpiry) {
      return cached;
    }

    try {
      const balance = await this.fetchBalanceFromPolymarket(address);

      this.balanceCache.set(cacheKey, balance);
      this.cacheTimes.set(cacheKey, now);

      return balance;
    } catch (error) {
      console.error('Failed to fetch Polymarket balance:', error);
      throw error;
    }
  }

  static async getBalanceByAddress(address: string, userId?: string): Promise<PolymarketBalance> {
    const now = Date.now();
    const cacheKey = this.getCacheKey(address, userId);
    const cached = this.balanceCache.get(cacheKey);
    const cacheTime = this.cacheTimes.get(cacheKey) || 0;

    if (cached && now - cacheTime < this.cacheExpiry) {
      return cached;
    }

    try {
      const balance = await this.fetchBalanceFromPolymarket(address, userId);

      this.balanceCache.set(cacheKey, balance);
      this.cacheTimes.set(cacheKey, now);

      return balance;
    } catch (error) {
      console.error('Failed to fetch Polymarket balance:', error);
      throw error;
    }
  }

  private static async fetchBalanceFromPolymarket(
    address: string,
    userId?: string
  ): Promise<PolymarketBalance> {
    try {
      console.log('Fetching balance for wallet address:', address);

      const clobBalance = 0;
      let onChainBalance = 0;
      let funderAddr = address;
      let authenticatedBalance: AuthenticatedBalanceResponse | null = null;
      let unclaimedWinnings = 0;
      let positionValue = 0;

      if (userId) {
        try {
          const authResult = await this.fetchAuthenticatedBalance(userId);
          if (authResult) {
            authenticatedBalance = authResult;
            positionValue = authResult.lockedInPositions || 0;
            if (authResult.funderAddress) {
              funderAddr = authResult.funderAddress;
            }
            if (typeof authResult.unclaimedWinnings === 'number') {
              unclaimedWinnings = authResult.unclaimedWinnings;
            }
            if (authResult.availableBalance > 0 || authResult.lockedInPositions > 0) {
              console.log('Authenticated balance:', authResult);
            }
          }
        } catch (e) {
          console.warn('Authenticated balance fetch failed:', e);
        }
      }

      try {
        const chainData = await this.fetchOnChainBalance(funderAddr);
        onChainBalance = chainData.balance;
        console.log('On-chain USDC balance for', funderAddr, ':', onChainBalance);
      } catch (e) {
        console.warn('On-chain balance fetch failed:', e);
      }

      if (!authenticatedBalance) {
        const positionsData = await this.fetchPositionsFromAPI(funderAddr);

        if (Array.isArray(positionsData)) {
          positionsData.forEach((position: any) => {
            const posValue = parseFloat(position.size || position.value || '0');
            positionValue += posValue;
            if (position.outcome === 'WON' || position.claimable) {
              unclaimedWinnings += posValue;
            }
          });
        }
      }

      let dataApiValue = 0;
      if (!authenticatedBalance) {
        try {
          dataApiValue = await this.fetchCLOBBalance(funderAddr);
          console.log('Data API portfolio value:', dataApiValue, 'for address:', funderAddr);
        } catch (e) {
          console.warn('Data API fetch failed:', e);
        }
      }

      const totalBalance = authenticatedBalance
        ? authenticatedBalance.totalBalance
        : Math.max(onChainBalance + clobBalance + positionValue, dataApiValue);
      const availableBalance = authenticatedBalance
        ? authenticatedBalance.availableBalance
        : onChainBalance + clobBalance;
      const lockedInPositions = authenticatedBalance
        ? authenticatedBalance.lockedInPositions
        : positionValue;

      const result = {
        totalBalance,
        availableBalance: Math.max(0, availableBalance),
        lockedInPositions: Math.max(0, lockedInPositions),
        unclaimedWinnings,
        lastUpdated: Date.now(),
      };

      console.log('Final balance result:', result);
      return result;
    } catch (error) {
      console.error('Failed to fetch balance from Polymarket:', error);
      throw error;
    }
  }

  private static async fetchAuthenticatedBalance(userId: string): Promise<AuthenticatedBalanceResponse | null> {
    try {
      console.log('[AuthBalance] Calling edge function for user:', userId);

      const { data, response, text } = await callAuthenticatedEdgeFunctionRaw<AuthenticatedBalanceResponse>({
        functionName: 'polymarket-auth',
        body: { action: 'balance', user_id: userId },
        throwOnError: false,
      });
      console.log('[AuthBalance] Response status:', response.status, 'body:', text.substring(0, 500));

      if (!response.ok) {
        console.warn('[AuthBalance] Request failed:', response.status, text);
        return null;
      }

      return {
        totalBalance: data.totalBalance || 0,
        availableBalance: data.availableBalance || 0,
        lockedInPositions: data.lockedInPositions || Math.max((data.totalBalance || 0) - (data.availableBalance || 0), 0),
        unclaimedWinnings: data.unclaimedWinnings || 0,
        funderAddress: data.funderAddress || undefined,
        error: data.error,
      };
    } catch (error) {
      console.warn('[AuthBalance] Error:', error);
      return null;
    }
  }

  private static async fetchCLOBBalance(address: string): Promise<number> {
    try {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

      const response = await fetch(
        `${supabaseUrl}/functions/v1/polymarket-proxy?endpoint=balance&address=${address}`,
        {
          headers: {
            'Authorization': `Bearer ${supabaseKey}`,
          },
        }
      );

      if (!response.ok) {
        console.warn('Failed to fetch data API balance:', response.status);
        return 0;
      }

      const data = await response.json();

      if (Array.isArray(data) && data.length > 0) {
        const val = parseFloat(data[0].value);
        return isNaN(val) ? 0 : val;
      }

      if (data && typeof data.value === 'number') {
        return data.value;
      }

      console.log('[fetchCLOBBalance] Unexpected response shape:', JSON.stringify(data).substring(0, 200));
      return 0;
    } catch (error) {
      console.warn('Error fetching data API balance:', error);
      return 0;
    }
  }

  private static async fetchOnChainBalance(address: string): Promise<{ balance: number; allowance: number }> {
    try {
      const provider = await this.getWorkingProvider();
      const usdcContract = new Contract(USDC_CONTRACT, ERC20_ABI, provider);

      const [balanceWei, allowanceWei] = await Promise.all([
        usdcContract.balanceOf(address),
        usdcContract.allowance(address, CTF_EXCHANGE),
      ]);

      const balance = Number(balanceWei) / Math.pow(10, USDC_DECIMALS);
      const allowance = Number(allowanceWei) / Math.pow(10, USDC_DECIMALS);

      return { balance, allowance };
    } catch (error) {
      console.error('Error fetching on-chain balance:', error);
      return { balance: 0, allowance: 0 };
    }
  }

  private static async getWorkingProvider(): Promise<JsonRpcProvider> {
    const errors: string[] = [];

    for (const rpcUrl of POLYGON_RPC_ENDPOINTS) {
      try {
        console.log('Trying RPC endpoint:', rpcUrl);
        const provider = new JsonRpcProvider(rpcUrl, undefined, {
          staticNetwork: true,
        });

        const blockNumber = await Promise.race([
          provider.getBlockNumber(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Timeout')), 5000)
          ),
        ]);

        console.log('Successfully connected to:', rpcUrl, 'Block:', blockNumber);
        return provider;
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.warn(`RPC endpoint ${rpcUrl} failed:`, errorMsg);
        errors.push(`${rpcUrl}: ${errorMsg}`);
        continue;
      }
    }

    console.error('All RPC endpoints failed:', errors);
    throw new Error('All Polygon RPC endpoints failed. Errors: ' + errors.join('; '));
  }

  private static async fetchPositionsFromAPI(address: string): Promise<any[]> {
    try {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

      const response = await fetch(
        `${supabaseUrl}/functions/v1/polymarket-proxy?endpoint=positions&address=${address}`,
        {
          headers: {
            'Authorization': `Bearer ${supabaseKey}`,
          },
        }
      );

      if (!response.ok) {
        console.warn('Failed to fetch positions from API');
        return [];
      }

      const data = await response.json();
      return Array.isArray(data) ? data : [];
    } catch (error) {
      console.warn('Error fetching positions:', error);
      return [];
    }
  }

  private static getMockBalance(): PolymarketBalance {
    return {
      totalBalance: 1000 + Math.random() * 500,
      availableBalance: 750 + Math.random() * 200,
      lockedInPositions: 150 + Math.random() * 100,
      unclaimedWinnings: 100 + Math.random() * 50,
      lastUpdated: Date.now(),
    };
  }

  static async getClaimablePositions(
    userId: string
  ): Promise<ClaimablePosition[]> {
    void userId;
    return [];
  }

  static async claimWinnings(
    privateKey: string,
    marketIds: string[]
  ): Promise<{ success: boolean; claimed: number; fee: number; errors: string[] }> {
    try {
      void privateKey;
      let totalClaimed = 0;
      let totalFee = 0;
      const errors: string[] = [];

      for (const marketId of marketIds) {
        try {
          const result = await callAuthenticatedEdgeFunction<{
            success: boolean;
            claimed_amount: number;
            fee_amount: number;
          }>({
            functionName: 'trading-worker',
            body: {
              action: 'claim',
              condition_id: marketId,
            },
          });

          totalClaimed += Number(result.claimed_amount || 0);
          totalFee += Number(result.fee_amount || 0);
        } catch (error: any) {
          errors.push(`Failed to claim ${marketId}: ${error?.message || error}`);
        }
      }

      return {
        success: errors.length === 0,
        claimed: Math.max(0, totalClaimed - totalFee),
        fee: totalFee,
        errors,
      };
    } catch (error) {
      return {
        success: false,
        claimed: 0,
        fee: 0,
        errors: [error instanceof Error ? error.message : 'Unknown error'],
      };
    }
  }

  private static async claimSingleMarket(
    wallet: Wallet,
    marketId: string
  ): Promise<number> {
    void wallet;

    const result = await callAuthenticatedEdgeFunction<{
      success: boolean;
      claimed_amount: number;
      fee_amount: number;
    }>({
      functionName: 'trading-worker',
      body: {
        action: 'claim',
        condition_id: marketId,
      },
    });

    return Math.max(0, Number(result.claimed_amount || 0) - Number(result.fee_amount || 0));
  }

  static async autoClaimWinnings(
    userId: string,
    privateKey: string
  ): Promise<{ claimed: number; count: number; fee: number }> {
    try {
      const claimablePositions = await this.getClaimablePositions(userId);

      const wonPositions = claimablePositions.filter(
        (p) => p.outcome === 'WON'
      );

      if (wonPositions.length === 0) {
        return { claimed: 0, count: 0, fee: 0 };
      }

      const marketIds = wonPositions.map((p) => p.marketId);
      const result = await this.claimWinnings(privateKey, marketIds);

      return {
        claimed: result.claimed,
        count: wonPositions.length,
        fee: result.fee,
      };
    } catch (error) {
      console.error('Auto-claim failed:', error);
      return { claimed: 0, count: 0, fee: 0 };
    }
  }

  static clearCache() {
    this.balanceCache.clear();
    this.cacheTimes.clear();
  }
}
