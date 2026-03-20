import { type ChangeEvent, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Download, FileJson, Save, Settings, Upload } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { getDefaultConfig } from '../utils/configParser';
import { convertTomlToJson } from '../utils/tomlToJsonConverter';
import { DEFAULT_CONFIG } from '../utils/defaultConfig';
import { ServerBotService } from '../utils/serverBot';
import { BotStopConfirmModal } from './BotStopConfirmModal';
import { VisualConfigEditor } from './VisualConfigEditor';
import {
  buildModeConfigPatch,
  getRuntimeModeLabel,
  normalizeRuntimeModeConfig,
  resolveRuntimeMode,
  type ResolvedRuntimeMode,
  type RuntimeMode,
} from '../utils/runtimeMode';
import {
  getRuntimeModeSchemaFailureMessage,
  getRuntimeModeSchemaStatus,
  isRuntimeModeSchemaError,
  type RuntimeModeSchemaStatus,
} from '../utils/runtimeModeSchema';
import {
  assertRuntimeModeAccess,
  canAccessProtectedRuntimeModes,
  coerceRuntimeModeForIdentity,
  getVisibleRuntimeModes,
  sanitizeRuntimeConfigForIdentity,
} from '../utils/runtimeModeAccess';
import {
  getLegacyPolymarketProxyWarning,
  stripLegacyPolymarketProxyFields,
} from '../utils/managedPolymarketGateway';

function mergeWithDefaults(config: any): any {
  const merged = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (config.credentials) merged.credentials = { ...merged.credentials, ...config.credentials };
  if (config.mode) merged.mode = { ...merged.mode, ...config.mode };
  if (config.execution) merged.execution = { ...merged.execution, ...config.execution };
  if (config.trading) {
    merged.trading = { ...merged.trading, ...config.trading };
    if (config.trading.market_types) merged.trading.market_types = { ...merged.trading.market_types, ...config.trading.market_types };
    if (config.trading.buy_execution) merged.trading.buy_execution = { ...merged.trading.buy_execution, ...config.trading.buy_execution };
    if (config.trading.sell_execution) merged.trading.sell_execution = { ...merged.trading.sell_execution, ...config.trading.sell_execution };
    if (Array.isArray(config.trading.buy_triggers)) merged.trading.buy_triggers = config.trading.buy_triggers;
    if (Array.isArray(config.trading.sell_triggers)) merged.trading.sell_triggers = config.trading.sell_triggers;
  }
  if (config.analysis) {
    merged.analysis = { ...merged.analysis, ...config.analysis };
    if (Array.isArray(config.analysis.intervals)) merged.analysis.intervals = config.analysis.intervals;
  }
  return merged;
}

function stripLegacyPrivateKey(config: any): { config: any; hadLegacyPrivateKey: boolean } {
  const cloned = JSON.parse(JSON.stringify(config || {}));
  const hadLegacyPrivateKey = Boolean(cloned?.credentials?.poly_private_key);
  if (cloned?.credentials?.poly_private_key) delete cloned.credentials.poly_private_key;
  return { config: cloned, hadLegacyPrivateKey };
}

function dedupeMessages(messages: string[]): string[] {
  return [...new Set(messages.filter(Boolean))];
}

function parseJsonSafe(text: string): any | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isRuntimeSchemaRolloutMessage(error: unknown): boolean {
  const text = String(error || '');
  return /runtime-mode schema rollout is incomplete/i.test(text)
    || text.includes('20260315213000_add_runtime_mode_isolation.sql');
}

export function ConfigPanel() {
  const { user } = useAuth();
  const [configText, setConfigText] = useState('');
  const [selectedMode, setSelectedMode] = useState<RuntimeMode>('dry_run');
  const [savedMode, setSavedMode] = useState<RuntimeMode>('dry_run');
  const [polyFunder, setPolyFunder] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [showStopModal, setShowStopModal] = useState(false);
  const [pendingConfig, setPendingConfig] = useState<{ config: any; resolvedMode: ResolvedRuntimeMode; warnings?: string[] } | null>(null);
  const [activePositions, setActivePositions] = useState<any[]>([]);
  const [viewMode, setViewMode] = useState<'visual' | 'text'>('visual');
  const [runtimeSchemaStatus, setRuntimeSchemaStatus] = useState<RuntimeModeSchemaStatus | null>(null);

  const parsedDraft = useMemo(() => parseJsonSafe(configText), [configText]);
  const editorConfig = useMemo(() => {
    const stripped = stripLegacyPolymarketProxyFields(parsedDraft || DEFAULT_CONFIG).config;
    return sanitizeRuntimeConfigForIdentity(
      mergeWithDefaults(stripped),
      user,
      selectedMode,
    );
  }, [parsedDraft, selectedMode, user]);
  const canUseProtectedRuntimeModes = useMemo(() => canAccessProtectedRuntimeModes(user), [user]);
  const visibleModeOptions = useMemo(() => getVisibleRuntimeModes(user), [user]);
  const draftValidation = useMemo(() => {
    try {
      const resolved = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...(parsedDraft || DEFAULT_CONFIG),
        dry_run: selectedMode === 'dry_run',
        runtime_mode: selectedMode,
      }), user?.id || 'draft');
      return { resolved, error: '' };
    } catch (error: any) {
      return { resolved: null, error: error?.message || 'Invalid runtime mode configuration' };
    }
  }, [parsedDraft, selectedMode, user?.id]);

  useEffect(() => {
    if (!user) return;
    void (async () => {
      setWarnings([]);
      setErrors([]);
      const schemaStatus = await getRuntimeModeSchemaStatus();
      setRuntimeSchemaStatus(schemaStatus);
      const { data } = await supabase.from('trading_configs').select('*').eq('user_id', user.id).maybeSingle();
      if (data?.config_data) {
        const sanitized = stripLegacyPrivateKey(data.config_data);
        const strippedProxyConfig = stripLegacyPolymarketProxyFields(sanitized.config);
        const resolved = resolveRuntimeMode(normalizeRuntimeModeConfig({
          ...strippedProxyConfig.config,
          dry_run: data.dry_run,
          runtime_mode: data.runtime_mode,
        }), user.id);
        const effectiveMode = coerceRuntimeModeForIdentity(resolved.kind, user);
        const effectiveConfig = effectiveMode === resolved.kind
          ? strippedProxyConfig.config
          : {
            ...strippedProxyConfig.config,
            mode: {
              ...(strippedProxyConfig.config?.mode || {}),
              ...buildModeConfigPatch(effectiveMode, strippedProxyConfig.config?.mode || {}),
            },
          };
        setSelectedMode(effectiveMode);
        setSavedMode(effectiveMode);
        setPolyFunder(data.poly_funder || strippedProxyConfig.config?.credentials?.poly_funder || '');
        setConfigText(JSON.stringify(
          sanitizeRuntimeConfigForIdentity(mergeWithDefaults(effectiveConfig), user, effectiveMode),
          null,
          2,
        ));
        if (sanitized.hadLegacyPrivateKey || strippedProxyConfig.removedFields.length || !schemaStatus.supported || effectiveMode !== resolved.kind) {
          setWarnings(dedupeMessages([
            ...(sanitized.hadLegacyPrivateKey ? ['Legacy poly_private_key was removed. Generate a secure wallet from the WALLET tab instead.'] : []),
            ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
            ...(!schemaStatus.supported ? [getRuntimeModeSchemaFailureMessage(schemaStatus.detail)] : []),
          ]));
        }
        return;
      }
      const defaultConfig = getDefaultConfig();
      setConfigText(JSON.stringify(
        sanitizeRuntimeConfigForIdentity(defaultConfig, user, 'dry_run'),
        null,
        2,
      ));
      if (!schemaStatus.supported) {
        setWarnings([getRuntimeModeSchemaFailureMessage(schemaStatus.detail)]);
      }
    })();
  }, [user]);

  function patchDraft(mutator: (draft: any) => void, fallbackMode: RuntimeMode = selectedMode) {
    const base = sanitizeRuntimeConfigForIdentity(
      mergeWithDefaults(stripLegacyPolymarketProxyFields(parsedDraft || DEFAULT_CONFIG).config),
      user,
      fallbackMode,
    );
    mutator(base);
    setConfigText(JSON.stringify(sanitizeRuntimeConfigForIdentity(base, user, fallbackMode), null, 2));
  }

  function handleModeChange(mode: RuntimeMode) {
    try {
      assertRuntimeModeAccess(mode, user);
    } catch (error: any) {
      setMessage(`ERROR: ${error?.message || error}`);
      return;
    }
    setSelectedMode(mode);
    patchDraft((draft) => {
      draft.mode = {
        ...draft.mode,
        ...buildModeConfigPatch(mode, draft.mode || {}),
      };
      if (!draft.mode.dry_run_initial_balance) draft.mode.dry_run_initial_balance = 1000;
      if (!draft.mode.current_dry_balance) draft.mode.current_dry_balance = draft.mode.dry_run_initial_balance;
      if (!draft.mode.shadow_initial_balance) draft.mode.shadow_initial_balance = 1000;
      if (!draft.mode.current_shadow_balance) draft.mode.current_shadow_balance = draft.mode.shadow_initial_balance;
    }, mode);
  }

  function normalizeForSave(configData: any): { config: any; resolvedMode: ResolvedRuntimeMode; warnings: string[] } {
    if (!user) {
      throw new Error('Not authenticated');
    }
    const stripped = stripLegacyPrivateKey(configData);
    if (stripped.hadLegacyPrivateKey) {
      throw new Error('Direct poly_private_key imports are disabled. Generate a new secure wallet in the WALLET tab.');
    }
    const strippedProxyConfig = stripLegacyPolymarketProxyFields(stripped.config);
    const merged = sanitizeRuntimeConfigForIdentity(
      mergeWithDefaults(strippedProxyConfig.config),
      user,
      selectedMode,
    );
    merged.mode = {
      ...merged.mode,
      ...buildModeConfigPatch(selectedMode, merged.mode || {}),
    };
    merged.mode.dry_run_initial_balance = Number(merged.mode.dry_run_initial_balance ?? 1000);
    merged.mode.current_dry_balance = Number(merged.mode.current_dry_balance ?? merged.mode.dry_run_initial_balance ?? 1000);
    merged.mode.shadow_initial_balance = Number(merged.mode.shadow_initial_balance ?? 1000);
    merged.mode.current_shadow_balance = Number(merged.mode.current_shadow_balance ?? merged.mode.shadow_initial_balance ?? 1000);
    merged.credentials = { ...(merged.credentials || {}) };
    if (polyFunder) {
      merged.credentials.poly_funder = polyFunder;
    } else {
      delete merged.credentials.poly_funder;
    }
    const resolvedMode = resolveRuntimeMode(normalizeRuntimeModeConfig({
      ...merged,
      dry_run: selectedMode === 'dry_run',
      runtime_mode: selectedMode,
    }), user.id);
    assertRuntimeModeAccess(resolvedMode.kind, user);
    return {
      config: merged,
      resolvedMode,
      warnings: dedupeMessages([
        ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
      ]),
    };
  }

  async function stopActiveSessionsForSave(prepared?: { resolvedMode: ResolvedRuntimeMode }) {
    if (!user) {
      throw new Error('Not authenticated');
    }

    const stopResult = await ServerBotService.stopBot(user.id);
    if (stopResult.success) {
      return;
    }

    if (!isRuntimeSchemaRolloutMessage(stopResult.message)) {
      throw new Error(stopResult.message);
    }

    const schemaStatus = runtimeSchemaStatus || await getRuntimeModeSchemaStatus();
    setRuntimeSchemaStatus(schemaStatus);
    const stoppedAt = new Date().toISOString();

    const { error: sessionError } = await supabase
      .from('bot_sessions')
      .update({
        is_active: false,
        stopped_at: stoppedAt,
      })
      .eq('user_id', user.id)
      .eq('is_active', true);

    if (sessionError) {
      throw sessionError;
    }

    const configUpdatePayload: Record<string, unknown> = {
      is_active: false,
      updated_at: stoppedAt,
    };

    if (schemaStatus.supported && prepared?.resolvedMode) {
      configUpdatePayload.runtime_mode = prepared.resolvedMode.kind;
    }

    const { error: configUpdateError } = await supabase
      .from('trading_configs')
      .update(configUpdatePayload)
      .eq('user_id', user.id);

    if (configUpdateError && !isRuntimeModeSchemaError(configUpdateError)) {
      throw configUpdateError;
    }

    const fallbackMessage = `[${prepared?.resolvedMode.label.toUpperCase() || 'RUNTIME'}] Active bot sessions were stopped with the direct database fallback because the hosted runtime schema cache is stale.`;
    const { error: fallbackLogError } = await supabase
      .from('bot_logs')
      .insert({
        user_id: user.id,
        ...(schemaStatus.supported && prepared?.resolvedMode ? { runtime_mode: prepared.resolvedMode.kind } : {}),
        log_type: 'warning',
        message: fallbackMessage,
      });

    if (fallbackLogError && !isRuntimeModeSchemaError(fallbackLogError)) {
      console.warn('Failed to write fallback stop log:', fallbackLogError);
    }
  }

  async function savePreparedConfig(prepared: { config: any; resolvedMode: ResolvedRuntimeMode; warnings?: string[] }, stoppedBots = false) {
    if (!user) return;
    const { config, resolvedMode } = prepared;
    let schemaStatus = runtimeSchemaStatus || await getRuntimeModeSchemaStatus();
    setRuntimeSchemaStatus(schemaStatus);

    const savePayload: Record<string, unknown> = {
      user_id: user.id,
      config_data: config,
      dry_run: resolvedMode.isDryRun,
      poly_funder: polyFunder || null,
      poly_private_key: null,
      is_active: false,
      updated_at: new Date().toISOString(),
    };

    if (schemaStatus.supported) {
      savePayload.runtime_mode = resolvedMode.kind;
    }

    let { error } = await supabase
      .from('trading_configs')
      .upsert(savePayload, { onConflict: 'user_id' });

    if (error) {
      if (isRuntimeModeSchemaError(error)) {
        const { runtime_mode: _ignoredRuntimeMode, ...legacyPayload } = savePayload;
        const retry = await supabase
          .from('trading_configs')
          .upsert(legacyPayload, { onConflict: 'user_id' });

        if (!retry.error) {
          schemaStatus = {
            supported: false,
            checkedAt: Date.now(),
            detail: schemaStatus.detail || 'trading_configs.runtime_mode',
          };
          setRuntimeSchemaStatus(schemaStatus);
          error = null;
        } else {
          error = retry.error;
        }
      }

      if (error) {
        if (isRuntimeModeSchemaError(error)) {
          throw new Error(getRuntimeModeSchemaFailureMessage(schemaStatus.detail));
        }
        throw error;
      }
    }

    const logMessages: Array<{ log_type: string; message: string }> = [{
      log_type: 'info',
      message: `[${resolvedMode.label.toUpperCase()}] Configuration saved${stoppedBots ? ' after stopping active bot sessions' : ''}.`,
    }];
    if (savedMode !== resolvedMode.kind) {
      logMessages.push({
        log_type: 'info',
        message: `Default runtime switched from ${getRuntimeModeLabel(savedMode)} to ${resolvedMode.label}.`,
      });
    }
    const logPayload = logMessages.map((entry) => ({
      user_id: user.id,
      ...(schemaStatus.supported ? { runtime_mode: resolvedMode.kind } : {}),
      ...entry,
    }));
    const { error: logInsertError } = await supabase.from('bot_logs').insert(logPayload);
    if (logInsertError && !isRuntimeModeSchemaError(logInsertError)) {
      console.warn('Failed to write config save audit logs:', logInsertError);
    }

    setConfigText(JSON.stringify(sanitizeRuntimeConfigForIdentity(config, user, resolvedMode.kind), null, 2));
    if (prepared.warnings?.length) {
      setWarnings((prev) => dedupeMessages([...prev, ...prepared.warnings!]));
    }
    setSelectedMode(resolvedMode.kind);
    setSavedMode(resolvedMode.kind);
    if (!schemaStatus.supported && (resolvedMode.isShadow || resolvedMode.isCanary)) {
      setWarnings((prev) => {
        const next = prev.filter((warning) => !warning.includes('20260315213000_add_runtime_mode_isolation.sql'));
        return [getRuntimeModeSchemaFailureMessage(schemaStatus.detail), ...next];
      });
      setMessage('CONFIG SAVED, BUT SHADOW/CANARY STARTUP STAYS BLOCKED UNTIL THE SUPABASE MIGRATION IS APPLIED');
    } else {
      setMessage('CONFIG SAVED SUCCESSFULLY');
    }
    setTimeout(() => setMessage(''), 3000);
  }

  async function saveConfigDirect(configData: any) {
    if (!user) return;
    setSaving(true);
    setMessage('');
    try {
      const prepared = normalizeForSave(configData);
      const { data: activeSessions } = await supabase
        .from('bot_sessions')
        .select('id')
        .eq('user_id', user.id)
        .eq('is_active', true);

      if (activeSessions?.length) {
        const { data: positions } = await supabase
          .from('positions')
          .select('*')
          .eq('user_id', user.id)
          .eq('is_active', true);

        if (positions?.length) {
          setActivePositions(positions);
          setPendingConfig(prepared);
          setShowStopModal(true);
          setSaving(false);
          return;
        }

        await stopActiveSessionsForSave(prepared);
        await savePreparedConfig(prepared, true);
      } else {
        await savePreparedConfig(prepared);
      }
    } catch (error: any) {
      setMessage(`ERROR: ${error?.message || error}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    if (!user) return;
    setSaving(true);
    setMessage('');
    try {
      const trimmed = configText.trim();
      let nextConfig: any;
      if (trimmed.startsWith('{')) {
        nextConfig = JSON.parse(configText);
      } else if (trimmed.startsWith('[') || trimmed.includes('=')) {
        const result = convertTomlToJson(configText);
        if (!result.success || !result.json) {
          throw new Error(`Failed to convert TOML: ${result.errors.join(', ')}`);
        }
        const sanitized = stripLegacyPrivateKey(result.json);
        const strippedProxyConfig = stripLegacyPolymarketProxyFields(sanitized.config);
        nextConfig = strippedProxyConfig.config;
        setWarnings(dedupeMessages(
          sanitized.hadLegacyPrivateKey
            ? [
              ...result.warnings,
              'Legacy poly_private_key was removed. Generate a secure wallet from the WALLET tab instead.',
              ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
            ]
            : [
              ...result.warnings,
              ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
            ],
        ));
        setErrors([]);
        try {
          const resolved = resolveRuntimeMode(normalizeRuntimeModeConfig({
            ...nextConfig,
            dry_run: nextConfig?.mode?.dry_run,
            runtime_mode: nextConfig?.mode?.mode,
          }), user.id);
          const effectiveMode = coerceRuntimeModeForIdentity(resolved.kind, user);
          nextConfig = {
            ...nextConfig,
            mode: {
              ...(nextConfig?.mode || {}),
              ...buildModeConfigPatch(effectiveMode, nextConfig?.mode || {}),
            },
          };
          nextConfig = sanitizeRuntimeConfigForIdentity(nextConfig, user, effectiveMode);
          setSelectedMode(effectiveMode);
        } catch {}
      } else {
        throw new Error('Unrecognized config format. Use JSON or TOML.');
      }
      await saveConfigDirect(nextConfig);
    } catch (error: any) {
      setMessage(`ERROR: ${error?.message || error}`);
      setSaving(false);
    }
  }

  async function handleConfirmStop() {
    if (!pendingConfig || !user) return;
    setShowStopModal(false);
    setSaving(true);
    try {
      await stopActiveSessionsForSave(pendingConfig);
      await savePreparedConfig(pendingConfig, true);
    } catch (error: any) {
      setMessage(`ERROR: ${error?.message || error}`);
    } finally {
      setPendingConfig(null);
      setActivePositions([]);
      setSaving(false);
    }
  }

  function handleCancelStop() {
    setShowStopModal(false);
    setPendingConfig(null);
    setActivePositions([]);
    setSaving(false);
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      processTomlContent(content, file.name);
    };
    reader.readAsText(file);
  }

  function processTomlContent(content: string, source: string) {
    setWarnings([]);
    setErrors([]);
    const result = convertTomlToJson(content);
    if (!result.success || !result.json) {
      setErrors(result.errors);
      setMessage('ERROR: Failed to convert TOML to JSON');
      return;
    }
    const sanitized = stripLegacyPrivateKey(result.json);
    const strippedProxyConfig = stripLegacyPolymarketProxyFields(sanitized.config);
    const normalized = sanitizeRuntimeConfigForIdentity(
      mergeWithDefaults(strippedProxyConfig.config),
      user,
      selectedMode,
    );
    let nextNormalized = normalized;
    setConfigText(JSON.stringify(normalized, null, 2));
    setWarnings(dedupeMessages(
      sanitized.hadLegacyPrivateKey
        ? [
          ...result.warnings,
          'Legacy poly_private_key was removed. Generate a secure wallet from the WALLET tab instead.',
          ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
        ]
        : [
          ...result.warnings,
          ...(strippedProxyConfig.removedFields.length ? [getLegacyPolymarketProxyWarning(strippedProxyConfig.removedFields)] : []),
        ],
    ));
    try {
      const resolved = resolveRuntimeMode(normalizeRuntimeModeConfig({
        ...normalized,
        dry_run: normalized?.mode?.dry_run,
        runtime_mode: normalized?.mode?.mode,
      }), user?.id || 'draft');
      const effectiveMode = coerceRuntimeModeForIdentity(resolved.kind, user);
      if (effectiveMode !== resolved.kind) {
        nextNormalized = {
          ...normalized,
          mode: {
            ...(normalized?.mode || {}),
            ...buildModeConfigPatch(effectiveMode, normalized?.mode || {}),
          },
        };
        nextNormalized = sanitizeRuntimeConfigForIdentity(nextNormalized, user, effectiveMode);
        setConfigText(JSON.stringify(nextNormalized, null, 2));
      }
      setSelectedMode(effectiveMode);
    } catch (error: any) {
      setErrors((prev) => [...prev, error?.message || 'Invalid runtime mode configuration in uploaded file']);
    }
    let successMsg = `CONFIG LOADED FROM ${source}`;
    if (result.warnings.length > 0) successMsg += ` (${result.warnings.length} auto-corrections applied)`;
    setMessage(successMsg);
    setTimeout(() => setMessage(''), 5000);
  }

  function handlePasteConfig() {
    navigator.clipboard.readText().then((text) => {
      processTomlContent(text, 'CLIPBOARD');
    }).catch(() => {
      setMessage('ERROR: Could not read clipboard');
      setTimeout(() => setMessage(''), 3000);
    });
  }

  return (
    <div className="p-4 md:p-8 overflow-x-hidden">
      <div className="max-w-5xl w-full space-y-6">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-xl md:text-2xl font-mono">CONFIGURATION</h2>
            <div className="flex flex-wrap gap-2">
              {visibleModeOptions.map((mode) => (
                <button
                  key={mode}
                  onClick={() => handleModeChange(mode)}
                  className={`px-3 py-2 border font-mono text-xs ${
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
                  {getRuntimeModeLabel(mode).toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="border border-white/20 p-4">
              <p className="mb-2 text-xs font-mono text-white/50">Runtime Summary</p>
              <p className="font-mono text-sm text-white/80">
                {draftValidation.error || `${getRuntimeModeLabel(selectedMode)} mode is configured as the default runtime for this user.`}
              </p>
              <p className="mt-2 font-mono text-[11px] text-white/50">
                {canUseProtectedRuntimeModes
                  ? 'Shadow blocks external writes. Canary must include explicit allowlists and caps or startup will fail closed.'
                  : 'This account uses the standard runtime set for normal trading.'}
              </p>
              <p className="mt-2 font-mono text-[11px] text-cyan-300/80">
                Polymarket connectivity now runs through an operator-managed shared gateway. Per-user proxy URLs are ignored and removed on save.
              </p>
            </div>

            <div className="border border-blue-500/30 bg-blue-500/5 p-4">
              <label className="mb-2 block text-xs font-mono font-bold text-blue-400">POLYMARKET FUNDER ADDRESS</label>
              <input
                type="text"
                value={polyFunder}
                onChange={(event) => setPolyFunder(event.target.value)}
                className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-blue-400"
                placeholder="0x..."
              />
              <p className="mt-2 text-xs text-white/60">
                Optional override for the proxy wallet/funder address the live runtimes use when authenticated Polymarket calls are made.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 border-b border-white/20">
          <button
            onClick={() => setViewMode('visual')}
            className={`flex items-center gap-2 px-4 py-2 border-b-2 font-mono text-sm ${
              viewMode === 'visual' ? 'border-green-500 text-green-500' : 'border-transparent text-white/50 hover:text-white/70'
            }`}
          >
            <Settings className="w-4 h-4" />
            VISUAL EDITOR
          </button>
          <button
            onClick={() => setViewMode('text')}
            className={`flex items-center gap-2 px-4 py-2 border-b-2 font-mono text-sm ${
              viewMode === 'text' ? 'border-green-500 text-green-500' : 'border-transparent text-white/50 hover:text-white/70'
            }`}
          >
            <FileJson className="w-4 h-4" />
            TEXT EDITOR
          </button>
        </div>

        {viewMode === 'visual' ? (
          <VisualConfigEditor
            initialConfig={editorConfig}
            selectedMode={selectedMode}
            modeOptions={visibleModeOptions}
            accessMessage={null}
            onModeChange={handleModeChange}
            onSave={async (nextConfig) => {
              setConfigText(JSON.stringify(nextConfig, null, 2));
              await saveConfigDirect(nextConfig);
            }}
          />
        ) : (
          <div className="border border-white/20 p-4 md:p-6 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="font-mono text-xs md:text-sm">TRADING CONFIG (JSON FORMAT)</h3>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={handlePasteConfig}
                  className="flex items-center justify-center gap-2 px-3 py-2 border border-white/30 hover:bg-white/10 font-mono text-xs"
                >
                  <Download className="w-4 h-4" />
                  PASTE TOML
                </button>
                <label className="flex items-center justify-center gap-2 px-3 py-2 border border-white/30 hover:bg-white/10 cursor-pointer font-mono text-xs">
                  <Upload className="w-4 h-4" />
                  UPLOAD TOML
                  <input type="file" accept=".toml" onChange={handleFileUpload} className="hidden" />
                </label>
              </div>
            </div>

            <textarea
              value={configText}
              onChange={(event) => setConfigText(event.target.value)}
              className="w-full h-72 md:h-96 bg-black border border-white/30 p-4 font-mono text-xs focus:outline-none focus:border-white resize-none"
              placeholder="Paste your configuration here..."
            />

            <div className="bg-blue-500/10 border border-blue-500/50 p-3">
              <p className="text-xs font-mono text-blue-400">
                Upload or paste TOML configs and the editor will normalize them to JSON. Legacy per-user proxy URL fields are removed automatically.
                {canUseProtectedRuntimeModes
                  ? ' Example files for `shadow`, `canary`, and `live` are available in `src/config/`.'
                  : ' Example configs are available in `src/config/`.'}
              </p>
            </div>
          </div>
        )}

        {errors.length > 0 && (
          <div className="border border-red-500/50 bg-red-500/10 p-4">
            <div className="mb-2 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-400 mt-0.5" />
              <p className="font-mono text-xs font-bold text-red-400">CONFIG ERRORS ({errors.length})</p>
            </div>
            <div className="space-y-1 pl-6">
              {errors.map((error, index) => (
                <p key={index} className="font-mono text-xs text-red-300">{error}</p>
              ))}
            </div>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="border border-yellow-500/50 bg-yellow-500/10 p-4">
            <div className="mb-2 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-yellow-400 mt-0.5" />
              <p className="font-mono text-xs font-bold text-yellow-400">WARNINGS ({warnings.length})</p>
            </div>
            <div className="space-y-1 pl-6">
              {warnings.map((warning, index) => (
                <p key={index} className="font-mono text-xs text-yellow-300">{warning}</p>
              ))}
            </div>
          </div>
        )}

        {message && (
          <div className={`border p-4 font-mono text-sm ${
            message.startsWith('ERROR')
              ? 'bg-red-500/10 border-red-500/50 text-red-400'
              : 'bg-green-500/10 border-green-500/50 text-green-400'
          }`}>
            {message}
          </div>
        )}

        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full bg-white text-black px-6 py-3 font-mono text-sm hover:bg-white/90 disabled:bg-white/50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          <Save className="w-4 h-4" />
          {saving ? 'SAVING...' : 'SAVE CONFIGURATION'}
        </button>
      </div>

      <BotStopConfirmModal
        isOpen={showStopModal}
        positions={activePositions}
        onConfirm={handleConfirmStop}
        onCancel={handleCancelStop}
      />
    </div>
  );
}
