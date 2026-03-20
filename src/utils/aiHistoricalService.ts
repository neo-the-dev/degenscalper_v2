import { supabase } from '../lib/supabase';
import { callAuthenticatedEdgeFunction } from './supabaseEdge';

export interface AIAnalysisStatus {
  asset: string;
  status: string;
  progress_pct: number;
  message: string;
}

export async function checkAIAnalysisNeeded(): Promise<{ needed: boolean; assets: string[] }> {
  const assets = ['BTC', 'ETH', 'SOL', 'XRP'];
  const missingAssets: string[] = [];

  for (const asset of assets) {
    const { data } = await supabase
      .from('ai_analysis_cache')
      .select('id, created_at, candles_analyzed')
      .eq('asset', asset)
      .eq('analysis_type', 'full_180d')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) {
      missingAssets.push(asset);
      continue;
    }

    if (!data.candles_analyzed || data.candles_analyzed === 0) {
      missingAssets.push(asset);
      continue;
    }

    const ageHours = (Date.now() - new Date(data.created_at).getTime()) / (1000 * 60 * 60);
    if (ageHours > 24) {
      missingAssets.push(asset);
    }
  }

  return { needed: missingAssets.length > 0, assets: missingAssets };
}

export async function triggerHistoricalAnalysis(
  userId: string,
  asset?: string
): Promise<boolean> {
  try {
    await callAuthenticatedEdgeFunction({
      functionName: 'historical-data-analyzer',
      body: { userId, asset },
    });
    return true;
  } catch {
    return false;
  }
}

export async function getAnalysisStatuses(): Promise<AIAnalysisStatus[]> {
  const { data } = await supabase
    .from('ai_analysis_status')
    .select('asset, status, progress_pct, message')
    .order('started_at', { ascending: false });

  if (!data) return [];

  const seen = new Set<string>();
  const statuses: AIAnalysisStatus[] = [];
  for (const row of data) {
    if (!seen.has(row.asset)) {
      seen.add(row.asset);
      statuses.push(row);
    }
  }

  return statuses;
}

export function subscribeToAnalysisStatus(
  onUpdate: (statuses: AIAnalysisStatus[]) => void
) {
  const channel = supabase
    .channel('ai-analysis-status')
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'ai_analysis_status',
      },
      async () => {
        const statuses = await getAnalysisStatuses();
        onUpdate(statuses);
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
