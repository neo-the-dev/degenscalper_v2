import TOML from 'toml';
import type { RuntimeMode } from './runtimeMode';

export interface TradingConfig {
  credentials: {
    poly_private_key?: string;
    poly_funder: string;
    gnosis_safe_proxy: boolean;
  };
  mode: {
    mode?: RuntimeMode;
    dry_run: boolean;
    shadow?: boolean;
    canary?: boolean;
    dry_run_initial_balance?: number;
    current_dry_balance?: number;
    shadow_initial_balance?: number;
    current_shadow_balance?: number;
    canary_constraints?: {
      allowed_assets?: string[];
      allowed_market_types?: string[];
      allowed_market_ids?: string[];
      allowed_slugs?: string[];
      max_concurrent_positions?: number;
      max_total_exposure?: number;
      max_trade_size?: number;
      max_orders_per_minute?: number;
    };
  };
  execution: {
    trade_size: number;
    trade_size_type?: string;
    trade_size_percent?: number;
    // Deprecated. Kept for backward-compatible parsing and stripped on save.
    clob_proxy_url?: string;
    gamma_proxy_url?: string;
    data_proxy_url?: string;
    polymarket_proxy_url?: string;
    public_api_proxy_url?: string;
  };
  trading: {
    allow_market_reentry: boolean;
    market_types: {
      enabled_types: string[];
      enabled_assets: string[];
    };
    buy_execution: {
      order_type: string;
      pricing_strategy: string;
      slippage_cents: number;
    };
    sell_execution: {
      order_type: string;
      pricing_strategy: string;
      slippage_cents: number;
    };
    buy_triggers: BuyTrigger[];
    sell_triggers: SellTrigger[];
  };
  analysis: {
    days_to_analyze: number;
    erase_cache: boolean;
    assets: string[];
    sampling_frequency: number;
    intervals: AnalysisInterval[];
  };
}

export interface BuyTrigger {
  name?: string;
  market_types?: string[];
  assets?: string[];
  time_left_min?: number;
  time_left_max?: number;
  rev_prob_max?: number;
  rev_prob_min?: number;
  price_max?: number;
  price_min?: number;
  pct_change_min?: number;
  pct_change_max?: number;
  require_price_above_target?: boolean;
  require_price_vs_prob_margin?: boolean;
  quartiles?: number[];
}

export interface SellTrigger extends BuyTrigger {
  require_price_below_target?: boolean;
  require_price_above_target?: boolean;
  take_profit_pct?: number;
  take_profit_cents?: number;
  stop_loss_pct?: number;
  stop_loss_cents?: number;
}

export interface AnalysisInterval {
  name: string;
  max_time_window: number;
  step_size: number;
  max_pct_change: number;
  pct_step: number;
  plot_thresholds: number[];
}

export function parseConfig(tomlString: string): TradingConfig {
  try {
    const trimmed = tomlString.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return JSON.parse(trimmed);
    }

    const cleanedToml = cleanTomlString(tomlString);

    try {
      const parsed = TOML.parse(cleanedToml);
      return parsed;
    } catch (parseError) {
      const lines = cleanedToml.split('\n');
      console.error('Failed to parse TOML. Attempting line-by-line analysis...');

      for (let i = 0; i < Math.min(lines.length, 50); i++) {
        const line = lines[i];
        if (line.trim() && !line.trim().startsWith('#')) {
          const chars = [...line].map((c, idx) => {
            const code = c.charCodeAt(0);
            if (code > 127 || (code >= 45 && code <= 45)) {
              return `[${idx}]='${c}'(${code})`;
            }
            return null;
          }).filter(Boolean);

          if (chars.length > 0) {
            console.error(`Line ${i + 1} has special chars: ${chars.join(', ')}`);
            console.error(`  Full line: ${line}`);
          }
        }
      }

      throw parseError;
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('TOML Parse Error:', errorMessage);
    console.error('Error object:', error);

    let friendlyMessage = 'Failed to parse configuration.\n\n';

    const lineMatch = errorMessage.match(/line[:\s]+(\d+)/i) ||
                     errorMessage.match(/at position (\d+)/i) ||
                     errorMessage.match(/\((\d+):/);
    const lineNum = lineMatch ? lineMatch[1] : 'unknown';

    if (errorMessage.includes('Expected') ||
        errorMessage.includes('Unexpected') ||
        errorMessage.includes('Invalid') ||
        errorMessage.includes('Expected "=" or [ \\t]')) {

      friendlyMessage += `TOML syntax error near line ${lineNum}.\n\n` +
        'Quick Fix:\n' +
        '1. Click "PASTE TOML" button instead of Ctrl+V\n' +
        '2. Or copy your config to Notepad first, then copy from there\n\n' +
        'Common issues:\n' +
        '• Special dashes from Word/Docs (— or –) instead of regular hyphen (-)\n' +
        '• Smart quotes from Word/Docs (" ") instead of straight quotes (")\n' +
        '• Spaces in section headers: use [my.section] not [my section]\n' +
        '• Missing quotes around string values\n' +
        '• Extra or missing commas in arrays\n\n' +
        `Debug info: ${errorMessage}`;
    } else if (errorMessage.includes('but "-"') || errorMessage.includes('dash')) {
      friendlyMessage += 'Special dash character detected.\n\n' +
        '**SOLUTION**: Use the "PASTE TOML" button - it automatically fixes this!\n\n' +
        'Or manually replace:\n' +
        '• Em-dashes (—) → regular hyphen (-)\n' +
        '• En-dashes (–) → regular hyphen (-)\n\n';
    } else if (errorMessage.includes('quote')) {
      friendlyMessage += 'Special quote character detected.\n\n' +
        '**SOLUTION**: Use the "PASTE TOML" button - it automatically fixes this!\n\n' +
        'Or manually replace smart quotes (" ") with straight quotes (")\n\n';
    } else if (errorMessage.includes('JSON')) {
      friendlyMessage += errorMessage + '\n\n';
    } else {
      friendlyMessage += `TOML parsing error: ${errorMessage}\n\n` +
        '**TIP**: Use the "PASTE TOML" button for automatic fixing.\n\n';
    }

    throw new Error(friendlyMessage);
  }
}

export const parseConfigFromToml = parseConfig;

function cleanTomlString(toml: string): string {
  let cleaned = toml
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  cleaned = cleaned
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[—–‐‑‒―−]/g, '-')
    .replace(/[\u2212]/g, '-')
    .replace(/[\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[""„‟]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[''‚‛]/g, "'")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F]/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2026]/g, '...')
    .replace(/[\u00AB\u00BB\u2039\u203A]/g, '"');

  const lines = cleaned.split('\n');
  const cleanedLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    if (line.includes('\t')) {
      line = line.replace(/\t/g, '  ');
    }

    line = line.replace(/\s+$/g, '');

    const trimmed = line.trim();
    if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) {
      const content = trimmed.slice(2, -2).trim();
      if (content.includes(' ')) {
        line = line.replace(/\[\[\s*(.+?)\s*\]\]/, (_, p1) => {
          return `[[${p1.replace(/\s+/g, '_')}]]`;
        });
      }
    } else if (trimmed.startsWith('[') && trimmed.endsWith(']') && !trimmed.includes('=')) {
      const content = trimmed.slice(1, -1).trim();
      if (content.includes(' ') && !content.includes('"') && !content.includes(',')) {
        line = line.replace(/\[\s*(.+?)\s*\]/, (_, p1) => {
          return `[${p1.replace(/\s+/g, '_')}]`;
        });
      }
    }

    cleanedLines.push(line);
  }

  const result = cleanedLines.join('\n');

  console.log('Cleaned TOML first 20 lines:');
  result.split('\n').slice(0, 20).forEach((line, idx) => {
    const charCodes = [...line].map(c => c.charCodeAt(0)).join(',');
    console.log(`Line ${idx + 1}: ${line}`);
    console.log(`  Char codes: ${charCodes}`);
  });

  return result;
}

export function getDefaultConfig(): TradingConfig {
  return {
    credentials: {
      poly_funder: '',
      gnosis_safe_proxy: false,
    },
    mode: {
      mode: 'dry_run',
      dry_run: true,
      shadow: false,
      canary: false,
      dry_run_initial_balance: 1000,
      current_dry_balance: 1000,
      shadow_initial_balance: 1000,
      current_shadow_balance: 1000,
      canary_constraints: {
        allowed_assets: ['BTC'],
        allowed_market_types: ['15m'],
        allowed_market_ids: [],
        allowed_slugs: [],
        max_concurrent_positions: 1,
        max_total_exposure: 25,
        max_trade_size: 5,
        max_orders_per_minute: 2,
      },
    },
    execution: {
      trade_size: 10,
      trade_size_type: 'fixed',
      trade_size_percent: 5,
    },
    trading: {
      allow_market_reentry: false,
      market_types: {
        enabled_types: ['5m', '15m', '1h'],
        enabled_assets: ['BTC', 'ETH', 'SOL', 'XRP'],
      },
      buy_execution: {
        order_type: 'limit',
        pricing_strategy: 'midpoint',
        slippage_cents: 0,
      },
      sell_execution: {
        order_type: 'market',
        pricing_strategy: 'cross_spread',
        slippage_cents: 5,
      },
      buy_triggers: [
        {
          market_types: ['5m', '15m', '1h'],
          assets: ['BTC', 'ETH'],
          time_left_min: 120,
          time_left_max: 900,
          rev_prob_max: 0.3,
          price_max: 70,
          pct_change_min: 0.01,
          require_price_above_target: true,
          require_price_vs_prob_margin: true,
          quartiles: [1, 2],
        },
      ],
      sell_triggers: [
        {
          time_left_min: 1,
          require_price_below_target: true,
          quartiles: [1, 2, 3, 4],
        },
        {
          market_types: ['5m', '15m', '1h'],
          assets: ['BTC', 'ETH'],
          time_left_min: 1,
          rev_prob_min: 0.4,
          quartiles: [1, 2, 3, 4],
        },
        {
          market_types: ['5m', '15m', '1h'],
          time_left_min: 1,
          stop_loss_pct: 0.1,
        },
        {
          market_types: ['5m', '15m', '1h'],
          assets: ['SOL'],
          time_left_min: 1,
          take_profit_pct: 0.1,
        },
        {
          market_types: ['5m', '15m', '1h'],
          time_left_min: 1,
          stop_loss_cents: 5.0,
        },
        {
          market_types: ['5m', '15m', '1h'],
          time_left_min: 1,
          take_profit_cents: 10.0,
        },
      ],
    },
    analysis: {
      days_to_analyze: 120,
      erase_cache: true,
      assets: ['BTC', 'ETH', 'SOL', 'XRP'],
      sampling_frequency: 1.0,
      intervals: [
        {
          name: '1s',
          max_time_window: 60,
          step_size: 1,
          max_pct_change: 1.0,
          pct_step: 0.01,
          plot_thresholds: [0.5, 0.2, 0.1, 0.05, 0.01],
        },
        {
          name: '1m',
          max_time_window: 60,
          step_size: 1,
          max_pct_change: 5.0,
          pct_step: 0.01,
          plot_thresholds: [5, 2, 1, 0.5, 0.1, 0.05],
        },
      ],
    },
  };
}
