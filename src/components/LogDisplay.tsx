import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { getRuntimeModeLabel, type RuntimeMode } from '../utils/runtimeMode';
import { canAccessProtectedRuntimeModes, isProtectedRuntimeMode } from '../utils/runtimeModeAccess';
import { Filter } from 'lucide-react';

interface LogEntry {
  id: string;
  message: string;
  log_type: string;
  created_at: string;
  runtime_mode?: RuntimeMode | null;
}

interface LogDisplayProps {
  runtimeMode?: RuntimeMode;
}

export function LogDisplay({ runtimeMode }: LogDisplayProps) {
  const { user } = useAuth();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<string>('ALL');
  const [modeFilter, setModeFilter] = useState<string>(runtimeMode || 'ALL');
  const logsRef = useRef<LogEntry[]>([]);
  const canUseProtectedRuntimeModes = canAccessProtectedRuntimeModes(user);

  useEffect(() => {
    if (!canUseProtectedRuntimeModes && isProtectedRuntimeMode(modeFilter as RuntimeMode)) {
      setModeFilter('ALL');
    }
  }, [canUseProtectedRuntimeModes, modeFilter]);

  const loadLogs = useCallback(async () => {
    if (!user) return;

    const { data } = await supabase
      .from('bot_logs')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(200);

    const filteredLogs = (data || []).filter((log) => {
      const runtimeMode = (log.runtime_mode || 'dry_run') as RuntimeMode;
      if (!canUseProtectedRuntimeModes && isProtectedRuntimeMode(runtimeMode)) {
        return false;
      }
      const matchesType = filter === 'ALL' || (log.log_type || '').toUpperCase() === filter;
      const matchesMode = modeFilter === 'ALL' || runtimeMode === modeFilter;
      return matchesType && matchesMode;
    });
    setLogs(filteredLogs);
  }, [canUseProtectedRuntimeModes, filter, modeFilter, user]);

  useEffect(() => {
    if (!runtimeMode || (canUseProtectedRuntimeModes || !isProtectedRuntimeMode(runtimeMode))) {
      setModeFilter(runtimeMode || 'ALL');
      return;
    }
    setModeFilter('ALL');
  }, [canUseProtectedRuntimeModes, runtimeMode]);

  useEffect(() => {
    if (!user) return;

    void loadLogs();

    const channel = supabase
      .channel(`system-logs-${user.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'bot_logs',
          filter: `user_id=eq.${user.id}`
        },
        (payload) => {
          const newLog = payload.new as LogEntry;
          if (newLog?.message) {
            const logType = (newLog.log_type || 'info').toUpperCase();
            const runtimeMode = (newLog.runtime_mode || 'dry_run') as RuntimeMode;
            if (!canUseProtectedRuntimeModes && isProtectedRuntimeMode(runtimeMode)) {
              return;
            }
            const runtimeMatches = modeFilter === 'ALL' || runtimeMode === modeFilter;
            if ((filter === 'ALL' || logType === filter) && runtimeMatches) {
              setLogs(prev => [newLog, ...prev.slice(0, 199)]);
            } else {
              logsRef.current = [newLog, ...logsRef.current.slice(0, 199)];
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
      };
  }, [canUseProtectedRuntimeModes, filter, loadLogs, modeFilter, user]);

  function getLogColor(level: string) {
    const upper = (level || '').toUpperCase();
    switch (upper) {
      case 'ERROR':
        return 'text-red-400';
      case 'WARNING':
        return 'text-yellow-400';
      case 'SUCCESS':
      case 'TRADE':
        return 'text-green-400';
      case 'INFO':
      default:
        return 'text-blue-400';
    }
  }

  return (
    <div className="p-8">
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h2 className="text-2xl font-mono">LIVE SYSTEM LOGS</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Filter className="w-4 h-4 text-white/50" />
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
          >
            <option value="ALL">ALL</option>
            <option value="INFO">INFO</option>
            <option value="SUCCESS">SUCCESS</option>
            <option value="WARNING">WARNING</option>
            <option value="ERROR">ERROR</option>
          </select>
          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value)}
            className="bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
          >
            <option value="ALL">ALL MODES</option>
            <option value="dry_run">{getRuntimeModeLabel('dry_run').toUpperCase()}</option>
            {canUseProtectedRuntimeModes && <option value="shadow">{getRuntimeModeLabel('shadow').toUpperCase()}</option>}
            {canUseProtectedRuntimeModes && <option value="canary">{getRuntimeModeLabel('canary').toUpperCase()}</option>}
            <option value="live">{getRuntimeModeLabel('live').toUpperCase()}</option>
          </select>
        </div>
      </div>

      <div className="border border-white/20 bg-black">
        <div className="p-6 h-[calc(100vh-240px)] overflow-auto font-mono text-xs space-y-1">
          {logs.length === 0 ? (
            <p className="text-white/50">NO LOGS AVAILABLE</p>
          ) : (
            logs.map((log) => (
              <div key={log.id} className={getLogColor(log.log_type)}>
                [{new Date(log.created_at).toLocaleTimeString()}] [{(log.runtime_mode || 'dry_run').toUpperCase()}] [{(log.log_type || 'info').toUpperCase()}] {log.message}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
