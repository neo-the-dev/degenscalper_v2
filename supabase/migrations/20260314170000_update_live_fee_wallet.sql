/*
  # Update Live Fee Wallet And Percentage

  1. Updates
    - Set the default live fee wallet to 0xa7876910cF4bB7011bEdf9B21D47184689271313
    - Set the platform fee percentage to 0.1%
    - Keep already transferred historical rows untouched
*/

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'trading_fees'
      AND column_name = 'fee_wallet'
  ) THEN
    ALTER TABLE trading_fees
      ALTER COLUMN fee_wallet SET DEFAULT '0xa7876910cF4bB7011bEdf9B21D47184689271313';
  END IF;
END $$;

UPDATE trading_fees
SET fee_wallet = '0xa7876910cF4bB7011bEdf9B21D47184689271313'
WHERE status <> 'transferred'
  AND lower(coalesce(fee_wallet, '')) <> lower('0xa7876910cF4bB7011bEdf9B21D47184689271313');

UPDATE platform_config
SET
  fee_wallet_address = '0xa7876910cF4bB7011bEdf9B21D47184689271313',
  fee_percentage = 0.1,
  updated_at = now();

INSERT INTO platform_config (fee_wallet_address, fee_percentage)
SELECT '0xa7876910cF4bB7011bEdf9B21D47184689271313', 0.1
WHERE NOT EXISTS (
  SELECT 1 FROM platform_config
);
