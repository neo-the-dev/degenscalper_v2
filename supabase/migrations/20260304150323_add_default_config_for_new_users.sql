/*
  # Add Default Config for New Users

  1. Changes
    - Create a function to insert default trading config for new users
    - Add a trigger to automatically create config when user signs up
    
  2. Notes
    - The default config is based on the standard config_(4).toml
    - Includes sensible defaults for beginners
    - Sets dry_run to true by default for safety
*/

CREATE OR REPLACE FUNCTION create_default_trading_config()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO trading_configs (user_id, config_data, is_active, dry_run, poly_funder)
  VALUES (
    NEW.id,
    '{
      "credentials": {
        "poly_private_key": "",
        "poly_funder": "",
        "gnosis_safe_proxy": false
      },
      "mode": {
        "dry_run": true,
        "dry_run_initial_balance": 1000.0
      },
      "execution": {
        "trade_size": 10
      },
      "trading": {
        "allow_market_reentry": false,
        "market_types": {
          "enabled_types": ["5m", "15m", "1h"],
          "enabled_assets": ["BTC", "ETH", "SOL", "XRP"]
        },
        "buy_execution": {
          "order_type": "limit",
          "pricing_strategy": "midpoint",
          "slippage_cents": 0
        },
        "sell_execution": {
          "order_type": "market",
          "pricing_strategy": "cross_spread",
          "slippage_cents": 5
        },
        "buy_triggers": [
          {
            "market_types": ["5m", "15m", "1h"],
            "assets": ["BTC", "ETH"],
            "time_left_min": 120,
            "time_left_max": 900,
            "rev_prob_max": 0.3,
            "price_max": 70,
            "pct_change_min": 0.01,
            "require_price_above_target": true,
            "require_price_vs_prob_margin": true,
            "quartiles": [1, 2]
          }
        ],
        "sell_triggers": [
          {
            "time_left_min": 1,
            "require_price_below_target": true,
            "quartiles": [1, 2, 3, 4]
          },
          {
            "market_types": ["5m", "15m", "1h"],
            "assets": ["BTC", "ETH"],
            "time_left_min": 1,
            "rev_prob_min": 0.4,
            "quartiles": [1, 2, 3, 4]
          },
          {
            "market_types": ["5m", "15m", "1h"],
            "time_left_min": 1,
            "stop_loss_pct": 0.1
          },
          {
            "market_types": ["5m", "15m", "1h"],
            "assets": ["SOL"],
            "time_left_min": 1,
            "take_profit_pct": 0.1
          },
          {
            "market_types": ["5m", "15m", "1h"],
            "time_left_min": 1,
            "stop_loss_cents": 5.0
          },
          {
            "market_types": ["5m", "15m", "1h"],
            "time_left_min": 1,
            "take_profit_cents": 10.0
          }
        ]
      },
      "analysis": {
        "days_to_analyze": 120,
        "erase_cache": true,
        "assets": ["BTC", "ETH", "SOL", "XRP"],
        "sampling_frequency": 1.0,
        "intervals": [
          {
            "name": "1s",
            "max_time_window": 60,
            "step_size": 1,
            "max_pct_change": 1.0,
            "pct_step": 0.01,
            "plot_thresholds": [0.5, 0.2, 0.1, 0.05, 0.01]
          },
          {
            "name": "1m",
            "max_time_window": 60,
            "step_size": 1,
            "max_pct_change": 5.0,
            "pct_step": 0.01,
            "plot_thresholds": [5, 2, 1, 0.5, 0.1, 0.05]
          }
        ]
      }
    }'::jsonb,
    false,
    true,
    ''
  )
  ON CONFLICT (user_id) DO NOTHING;

  
  RETURN NEW;

END;

$$ LANGUAGE plpgsql SECURITY DEFINER;


DROP TRIGGER IF EXISTS create_default_config_on_signup ON users;


CREATE TRIGGER create_default_config_on_signup
  AFTER INSERT ON users
  FOR EACH ROW
  EXECUTE FUNCTION create_default_trading_config();

;
