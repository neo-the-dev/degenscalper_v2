import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { CONFIG_SCHEMA, DEFAULT_CONFIG } from '../utils/defaultConfig';
import { buildModeConfigPatch, getRuntimeModeLabel, type RuntimeMode } from '../utils/runtimeMode';

interface VisualConfigEditorProps {
  initialConfig: any;
  selectedMode: RuntimeMode;
  modeOptions?: RuntimeMode[];
  accessMessage?: string | null;
  onModeChange: (mode: RuntimeMode) => void;
  onSave: (config: any) => Promise<void>;
}

const MODE_OPTIONS: RuntimeMode[] = ['dry_run', 'shadow', 'canary', 'live'];

export function VisualConfigEditor({
  initialConfig,
  selectedMode,
  modeOptions = MODE_OPTIONS,
  accessMessage = null,
  onModeChange,
  onSave,
}: VisualConfigEditorProps) {
  const [config, setConfig] = useState(initialConfig || DEFAULT_CONFIG);
  const [isSaving, setIsSaving] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('general');

  useEffect(() => {
    if (!initialConfig) return;
    setConfig({
      ...initialConfig,
      mode: {
        ...(initialConfig.mode || {}),
        ...buildModeConfigPatch(selectedMode, initialConfig.mode || {}),
      },
    });
  }, [initialConfig, selectedMode]);

  function updateField(path: string[], value: any) {
    setConfig((prev: any) => {
      const next = JSON.parse(JSON.stringify(prev));
      let current = next;
      for (let index = 0; index < path.length - 1; index += 1) {
        if (!current[path[index]]) current[path[index]] = {};
        current = current[path[index]];
      }
      current[path[path.length - 1]] = value;
      return next;
    });
  }

  function handleModeChange(mode: RuntimeMode) {
    onModeChange(mode);
    updateField(['mode'], {
      ...(config.mode || {}),
      ...buildModeConfigPatch(mode, config.mode || {}),
    });
  }

  function handleSave() {
    setIsSaving(true);
    void onSave({
      ...config,
      mode: {
        ...(config.mode || {}),
        ...buildModeConfigPatch(selectedMode, config.mode || {}),
      },
    }).finally(() => setIsSaving(false));
  }

  function handleReset() {
    const next = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    setConfig(next);
    onModeChange('dry_run');
  }

  function addTrigger(type: 'buy' | 'sell') {
    const newTrigger = {
      market_types: ['15m', '1h'],
      assets: ['BTC', 'ETH'],
      time_left_min: 60,
      quartiles: [1, 2, 3, 4],
    };
    setConfig((prev: any) => ({
      ...prev,
      trading: {
        ...prev.trading,
        [`${type}_triggers`]: [...(prev.trading?.[`${type}_triggers`] || []), newTrigger],
      },
    }));
  }

  function removeTrigger(type: 'buy' | 'sell', index: number) {
    setConfig((prev: any) => ({
      ...prev,
      trading: {
        ...prev.trading,
        [`${type}_triggers`]: prev.trading?.[`${type}_triggers`]?.filter((_: any, itemIndex: number) => itemIndex !== index) || [],
      },
    }));
  }

  function updateTrigger(type: 'buy' | 'sell', index: number, field: string, value: any) {
    setConfig((prev: any) => {
      const triggers = [...(prev.trading?.[`${type}_triggers`] || [])];
      triggers[index] = { ...triggers[index], [field]: value };
      return {
        ...prev,
        trading: {
          ...prev.trading,
          [`${type}_triggers`]: triggers,
        },
      };
    });
  }

  function toggleArrayValue(type: 'buy' | 'sell', index: number, field: string, value: any) {
    setConfig((prev: any) => {
      const triggers = [...(prev.trading?.[`${type}_triggers`] || [])];
      const current = Array.isArray(triggers[index]?.[field]) ? triggers[index][field] : [];
      triggers[index] = {
        ...triggers[index],
        [field]: current.includes(value) ? current.filter((item: any) => item !== value) : [...current, value],
      };
      return {
        ...prev,
        trading: {
          ...prev.trading,
          [`${type}_triggers`]: triggers,
        },
      };
    });
  }

  function removeTriggerField(type: 'buy' | 'sell', index: number, field: string) {
    setConfig((prev: any) => {
      const triggers = [...(prev.trading?.[`${type}_triggers`] || [])];
      const nextTrigger = { ...triggers[index] };
      delete nextTrigger[field];
      triggers[index] = nextTrigger;
      return {
        ...prev,
        trading: {
          ...prev.trading,
          [`${type}_triggers`]: triggers,
        },
      };
    });
  }

  return (
    <div className="space-y-4 overflow-x-hidden">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <h2 className="text-lg sm:text-xl font-mono">VISUAL CONFIG EDITOR</h2>
        <div className="flex gap-2 w-full sm:w-auto">
          <button onClick={handleReset} className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3 sm:px-4 py-2 border border-white/20 hover:bg-white/5 font-mono text-xs sm:text-sm">
            <RotateCcw className="w-4 h-4" />
            RESET
          </button>
          <button onClick={handleSave} disabled={isSaving} className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3 sm:px-4 py-2 bg-green-500 hover:bg-green-600 text-white font-mono text-xs sm:text-sm disabled:opacity-50">
            <Save className="w-4 h-4" />
            {isSaving ? 'SAVING...' : 'SAVE CONFIG'}
          </button>
        </div>
      </div>

      <div className="border-b border-white/20 -mx-4 px-4 overflow-x-auto scrollbar-hide">
        <div className="flex gap-1 sm:gap-4 font-mono text-xs sm:text-sm min-w-max">
          {['general', 'execution', 'buy_triggers', 'sell_triggers', 'analysis'].map((section) => (
            <button
              key={section}
              onClick={() => setActiveSection(section)}
              className={`px-2 sm:px-4 py-2 border-b-2 whitespace-nowrap ${
                activeSection === section ? 'border-green-500 text-green-500' : 'border-transparent text-white/50 hover:text-white/70'
              }`}
            >
              {section.toUpperCase().replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      <div className="border border-white/20 p-3 sm:p-6 space-y-6">
        {activeSection === 'general' && (
          <div className="space-y-6">
            <div>
              <h3 className="font-mono text-sm text-white/70 mb-4">RUNTIME MODE</h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {modeOptions.map((mode) => (
                  <button
                    key={mode}
                    onClick={() => handleModeChange(mode)}
                    className={`border p-3 text-left font-mono text-xs ${
                      selectedMode === mode
                        ? mode === 'shadow'
                          ? 'border-yellow-400 bg-yellow-500/10 text-yellow-300'
                          : mode === 'canary'
                            ? 'border-orange-400 bg-orange-500/10 text-orange-300'
                            : mode === 'live'
                              ? 'border-green-400 bg-green-500/10 text-green-300'
                              : 'border-blue-400 bg-blue-500/10 text-blue-300'
                        : 'border-white/20 text-white/60 hover:bg-white/5'
                    }`}
                  >
                    <div>{getRuntimeModeLabel(mode).toUpperCase()}</div>
                    <div className="mt-2 text-[11px] text-white/50">
                      {mode === 'shadow'
                        ? 'Read real markets, block side effects'
                        : mode === 'canary'
                          ? 'Live orders behind strict rollout caps'
                          : mode === 'live'
                            ? 'Full production execution'
                            : 'Fully simulated runtime'}
                    </div>
                  </button>
                ))}
              </div>
              {accessMessage && (
                <p className="mt-3 font-mono text-[11px] text-white/50">
                  {accessMessage}
                </p>
              )}
            </div>

            {(selectedMode === 'dry_run' || selectedMode === 'shadow') && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {selectedMode === 'dry_run' && (
                  <>
                    <InputField
                      label="Dry Run Initial Balance"
                      value={config.mode?.dry_run_initial_balance || 1000}
                      onChange={(value) => updateField(['mode', 'dry_run_initial_balance'], Number(value))}
                    />
                    <InputField
                      label="Dry Run Current Balance"
                      value={config.mode?.current_dry_balance || config.mode?.dry_run_initial_balance || 1000}
                      onChange={(value) => updateField(['mode', 'current_dry_balance'], Number(value))}
                    />
                  </>
                )}
                {selectedMode === 'shadow' && (
                  <>
                    <InputField
                      label="Shadow Initial Balance"
                      value={config.mode?.shadow_initial_balance || 1000}
                      onChange={(value) => updateField(['mode', 'shadow_initial_balance'], Number(value))}
                    />
                    <InputField
                      label="Shadow Current Balance"
                      value={config.mode?.current_shadow_balance || config.mode?.shadow_initial_balance || 1000}
                      onChange={(value) => updateField(['mode', 'current_shadow_balance'], Number(value))}
                    />
                  </>
                )}
              </div>
            )}

            {selectedMode === 'canary' && (
              <div className="border border-orange-500/30 bg-orange-500/5 p-4 space-y-4">
                <p className="font-mono text-xs text-orange-300">CANARY CONSTRAINTS</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <ArrayInput
                    label="Allowed Assets"
                    value={config.mode?.canary_constraints?.allowed_assets || []}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'allowed_assets'], value)}
                    placeholder="BTC, ETH"
                  />
                  <ArrayInput
                    label="Allowed Market Types"
                    value={config.mode?.canary_constraints?.allowed_market_types || []}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'allowed_market_types'], value)}
                    placeholder="15m, 1h"
                  />
                  <ArrayInput
                    label="Allowed Market IDs"
                    value={config.mode?.canary_constraints?.allowed_market_ids || []}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'allowed_market_ids'], value)}
                    placeholder="market-id-1, market-id-2"
                  />
                  <ArrayInput
                    label="Allowed Slugs"
                    value={config.mode?.canary_constraints?.allowed_slugs || []}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'allowed_slugs'], value)}
                    placeholder="btc-updown-15m"
                  />
                  <InputField
                    label="Max Concurrent Positions"
                    value={config.mode?.canary_constraints?.max_concurrent_positions || 1}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'max_concurrent_positions'], Number(value))}
                  />
                  <InputField
                    label="Max Total Exposure"
                    value={config.mode?.canary_constraints?.max_total_exposure || 25}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'max_total_exposure'], Number(value))}
                  />
                  <InputField
                    label="Max Trade Size"
                    value={config.mode?.canary_constraints?.max_trade_size || 5}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'max_trade_size'], Number(value))}
                  />
                  <InputField
                    label="Max Orders / Minute"
                    value={config.mode?.canary_constraints?.max_orders_per_minute || 2}
                    onChange={(value) => updateField(['mode', 'canary_constraints', 'max_orders_per_minute'], Number(value))}
                  />
                </div>
              </div>
            )}

            <div>
              <h3 className="font-mono text-sm text-white/70 mb-4">MARKET SETTINGS</h3>
              <div className="space-y-3">
                <label className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={config.trading?.allow_market_reentry || false}
                    onChange={(event) => updateField(['trading', 'allow_market_reentry'], event.target.checked)}
                    className="w-4 h-4"
                  />
                  <span className="font-mono text-sm">Allow Market Re-entry</span>
                </label>

                <ToggleArrayField
                  label="Enabled Market Types"
                  values={config.trading?.market_types?.enabled_types || []}
                  options={CONFIG_SCHEMA.marketTypes}
                  onToggle={(value) => {
                    const current = config.trading?.market_types?.enabled_types || [];
                    const next = current.includes(value) ? current.filter((item: string) => item !== value) : [...current, value];
                    updateField(['trading', 'market_types', 'enabled_types'], next);
                  }}
                />

                <ToggleArrayField
                  label="Enabled Assets"
                  values={config.trading?.market_types?.enabled_assets || []}
                  options={CONFIG_SCHEMA.assets}
                  onToggle={(value) => {
                    const current = config.trading?.market_types?.enabled_assets || [];
                    const next = current.includes(value) ? current.filter((item: string) => item !== value) : [...current, value];
                    updateField(['trading', 'market_types', 'enabled_assets'], next);
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {activeSection === 'execution' && (
          <div className="space-y-6">
            <InputField
              label="Execution Trade Size"
              value={config.execution?.trade_size || 10}
              onChange={(value) => updateField(['execution', 'trade_size'], Number(value))}
            />
            <SelectField
              label="Execution Size Type"
              value={config.execution?.trade_size_type || 'fixed'}
              options={['fixed', 'percent']}
              onChange={(value) => updateField(['execution', 'trade_size_type'], value)}
            />
            {config.execution?.trade_size_type === 'percent' && (
              <InputField
                label="Execution Size Percent"
                value={config.execution?.trade_size_percent || 5}
                onChange={(value) => updateField(['execution', 'trade_size_percent'], Number(value))}
              />
            )}

            {selectedMode === 'dry_run' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <InputField
                  label="Dry Run Trade Size"
                  value={config.trading?.dry_trade_size || 10}
                  onChange={(value) => updateField(['trading', 'dry_trade_size'], Number(value))}
                />
                <SelectField
                  label="Dry Run Size Type"
                  value={config.trading?.dry_trade_size_type || 'fixed'}
                  options={['fixed', 'percent']}
                  onChange={(value) => updateField(['trading', 'dry_trade_size_type'], value)}
                />
              </div>
            )}

            <div className="border border-cyan-500/30 bg-cyan-500/5 p-4">
              <p className="font-mono text-xs text-cyan-300">POLYMARKET CONNECTIVITY</p>
              <p className="mt-2 font-mono text-[11px] text-white/60">
                Network routing is handled by the operator-managed shared gateway. End users no longer need to configure CLOB, Gamma, or Data proxy URLs in their bot config.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SelectField
                label="Buy Order Type"
                value={config.trading?.buy_execution?.order_type || 'limit'}
                options={CONFIG_SCHEMA.orderTypes}
                onChange={(value) => updateField(['trading', 'buy_execution', 'order_type'], value)}
              />
              <SelectField
                label="Buy Pricing Strategy"
                value={config.trading?.buy_execution?.pricing_strategy || 'midpoint'}
                options={CONFIG_SCHEMA.pricingStrategies}
                onChange={(value) => updateField(['trading', 'buy_execution', 'pricing_strategy'], value)}
              />
              <InputField
                label="Buy Slippage (cents)"
                value={config.trading?.buy_execution?.slippage_cents || 0}
                onChange={(value) => updateField(['trading', 'buy_execution', 'slippage_cents'], Number(value))}
              />
              <SelectField
                label="Sell Order Type"
                value={config.trading?.sell_execution?.order_type || 'market'}
                options={CONFIG_SCHEMA.orderTypes}
                onChange={(value) => updateField(['trading', 'sell_execution', 'order_type'], value)}
              />
              <SelectField
                label="Sell Pricing Strategy"
                value={config.trading?.sell_execution?.pricing_strategy || 'cross_spread'}
                options={CONFIG_SCHEMA.pricingStrategies}
                onChange={(value) => updateField(['trading', 'sell_execution', 'pricing_strategy'], value)}
              />
              <InputField
                label="Sell Slippage (cents)"
                value={config.trading?.sell_execution?.slippage_cents || 5}
                onChange={(value) => updateField(['trading', 'sell_execution', 'slippage_cents'], Number(value))}
              />
            </div>
          </div>
        )}

        {activeSection === 'buy_triggers' && (
          <TriggerSection
            title="BUY TRIGGERS"
            type="buy"
            triggers={config.trading?.buy_triggers || []}
            onAdd={() => addTrigger('buy')}
            onRemove={removeTrigger}
            onUpdate={updateTrigger}
            onToggleArray={toggleArrayValue}
            onRemoveField={removeTriggerField}
          />
        )}

        {activeSection === 'sell_triggers' && (
          <TriggerSection
            title="SELL TRIGGERS"
            type="sell"
            triggers={config.trading?.sell_triggers || []}
            onAdd={() => addTrigger('sell')}
            onRemove={removeTrigger}
            onUpdate={updateTrigger}
            onToggleArray={toggleArrayValue}
            onRemoveField={removeTriggerField}
          />
        )}

        {activeSection === 'analysis' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <InputField
              label="Days to Analyze"
              value={config.analysis?.days_to_analyze || 120}
              onChange={(value) => updateField(['analysis', 'days_to_analyze'], Number(value))}
            />
            <InputField
              label="Sampling Frequency"
              value={config.analysis?.sampling_frequency || 1}
              onChange={(value) => updateField(['analysis', 'sampling_frequency'], Number(value))}
            />
            <label className="flex items-center gap-3 border border-white/20 p-4">
              <input
                type="checkbox"
                checked={config.analysis?.erase_cache || false}
                onChange={(event) => updateField(['analysis', 'erase_cache'], event.target.checked)}
                className="w-4 h-4"
              />
              <span className="font-mono text-sm">Erase Cache on Restart</span>
            </label>
          </div>
        )}
      </div>
    </div>
  );
}

function InputField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className="font-mono text-xs text-white/70">{label}</label>
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full mt-1 px-3 py-2 bg-black border border-white/20 font-mono text-sm"
      />
    </div>
  );
}

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className="font-mono text-xs text-white/70">{label}</label>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full mt-1 px-3 py-2 bg-black border border-white/20 font-mono text-sm"
      >
        {options.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    </div>
  );
}

function ArrayInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
}) {
  return (
    <div>
      <label className="font-mono text-xs text-white/70">{label}</label>
      <input
        type="text"
        value={(value || []).join(', ')}
        onChange={(event) => onChange(event.target.value.split(',').map((item) => item.trim()).filter(Boolean))}
        placeholder={placeholder}
        className="w-full mt-1 px-3 py-2 bg-black border border-white/20 font-mono text-sm"
      />
    </div>
  );
}

function ToggleArrayField({
  label,
  values,
  options,
  onToggle,
}: {
  label: string;
  values: string[];
  options: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <div>
      <label className="font-mono text-xs text-white/70">{label}</label>
      <div className="flex gap-2 mt-1 flex-wrap">
        {options.map((option) => (
          <button
            key={option}
            onClick={() => onToggle(option)}
            className={`px-3 py-1 border font-mono text-xs ${
              values.includes(option) ? 'bg-green-500 border-green-500 text-white' : 'border-white/20 text-white/50'
            }`}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

function TriggerSection({
  title,
  type,
  triggers,
  onAdd,
  onRemove,
  onUpdate,
  onToggleArray,
  onRemoveField,
}: {
  title: string;
  type: 'buy' | 'sell';
  triggers: any[];
  onAdd: () => void;
  onRemove: (type: 'buy' | 'sell', index: number) => void;
  onUpdate: (type: 'buy' | 'sell', index: number, field: string, value: any) => void;
  onToggleArray: (type: 'buy' | 'sell', index: number, field: string, value: any) => void;
  onRemoveField: (type: 'buy' | 'sell', index: number, field: string) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-mono text-sm text-white/70">{title}</h3>
        <button onClick={onAdd} className="flex items-center gap-2 px-3 py-1 border border-green-500 text-green-500 hover:bg-green-500/10 font-mono text-xs">
          <Plus className="w-3 h-3" />
          ADD TRIGGER
        </button>
      </div>
      <div className="space-y-4">
        {triggers.map((trigger, index) => (
          <TriggerEditor
            key={`${type}-${index}`}
            type={type}
            trigger={trigger}
            index={index}
            onUpdate={(field, value) => onUpdate(type, index, field, value)}
            onRemove={() => onRemove(type, index)}
            onToggleArray={(field, value) => onToggleArray(type, index, field, value)}
            onRemoveField={(field) => onRemoveField(type, index, field)}
          />
        ))}
      </div>
    </div>
  );
}

interface TriggerEditorProps {
  type: 'buy' | 'sell';
  trigger: any;
  index: number;
  onUpdate: (field: string, value: any) => void;
  onRemove: () => void;
  onToggleArray: (field: string, value: any) => void;
  onRemoveField: (field: string) => void;
}

function TriggerEditor({ type, trigger, index, onUpdate, onRemove, onToggleArray, onRemoveField }: TriggerEditorProps) {
  const schema = type === 'buy' ? CONFIG_SCHEMA.buyTriggerFields : CONFIG_SCHEMA.sellTriggerFields;
  const [showAdvanced, setShowAdvanced] = useState(false);

  return (
    <div className={`border ${type === 'buy' ? 'border-green-500/30' : 'border-red-500/30'} p-4 space-y-3`}>
      <div className="flex items-center justify-between">
        <h4 className="font-mono text-xs text-white/70">TRIGGER {index + 1}</h4>
        <button onClick={onRemove} className="text-red-500 hover:text-red-400">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {Object.entries(schema).map(([field, fieldConfig]: [string, any]) => {
          const hasValue = trigger[field] !== undefined;
          if (!hasValue && fieldConfig.optional && !showAdvanced) return null;

          if (fieldConfig.type === 'array') {
            return (
              <div key={field} className="col-span-2">
                <div className="flex items-center justify-between">
                  <label className="font-mono text-xs text-white/70">{field.replace(/_/g, ' ').toUpperCase()}</label>
                  {fieldConfig.optional && hasValue && (
                    <button onClick={() => onRemoveField(field)} className="text-xs text-red-500 hover:text-red-400">Remove</button>
                  )}
                </div>
                <div className="flex gap-2 mt-1 flex-wrap">
                  {fieldConfig.options.map((option: any) => (
                    <button
                      key={option}
                      onClick={() => onToggleArray(field, option)}
                      className={`px-2 py-1 border font-mono text-xs ${
                        (trigger[field] || []).includes(option)
                          ? `${type === 'buy' ? 'bg-green-500 border-green-500' : 'bg-red-500 border-red-500'} text-white`
                          : 'border-white/20 text-white/50'
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
            );
          }

          if (fieldConfig.type === 'boolean') {
            return (
              <div key={field} className="col-span-2">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={trigger[field] || false}
                      onChange={(event) => onUpdate(field, event.target.checked)}
                      className="w-4 h-4"
                    />
                    <span className="font-mono text-xs">{field.replace(/_/g, ' ').toUpperCase()}</span>
                  </label>
                  {fieldConfig.optional && hasValue && (
                    <button onClick={() => onRemoveField(field)} className="text-xs text-red-500 hover:text-red-400">Remove</button>
                  )}
                </div>
              </div>
            );
          }

          return (
            <div key={field}>
              <div className="flex items-center justify-between">
                <label className="font-mono text-xs text-white/70">
                  {field.replace(/_/g, ' ').toUpperCase()}
                  {fieldConfig.unit && ` (${fieldConfig.unit})`}
                </label>
                {fieldConfig.optional && hasValue && (
                  <button onClick={() => onRemoveField(field)} className="text-xs text-red-500 hover:text-red-400">x</button>
                )}
              </div>
              <input
                type="number"
                value={trigger[field] ?? ''}
                onChange={(event) => onUpdate(field, event.target.value === '' ? undefined : parseFloat(event.target.value))}
                className="w-full mt-1 px-2 py-1 bg-black border border-white/20 font-mono text-xs"
                min={fieldConfig.min}
                max={fieldConfig.max}
                step={fieldConfig.step || 1}
              />
            </div>
          );
        })}
      </div>

      <button onClick={() => setShowAdvanced(!showAdvanced)} className="text-xs text-white/50 hover:text-white/70 font-mono">
        {showAdvanced ? 'Hide' : 'Show'} Optional Fields
      </button>
    </div>
  );
}
