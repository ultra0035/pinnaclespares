import {
  createRealtimeClient,
  type RealtimeClient,
  type SealedLiveQuery,
} from '@neon/realtime/client';
import { apiRequest } from './api';

export type RealtimeQueryName = 'stock_live' | 'sales_live' | 'dashboard_live';
export type RealtimeConnectionStatus = 'disabled' | 'connecting' | 'live' | 'stale' | 'error';

interface RealtimeConfigResponse {
  enabled: boolean;
  url: string | null;
  storage_enabled?: boolean;
}

let configPromise: Promise<RealtimeConfigResponse> | null = null;
let clientInstance: RealtimeClient | null = null;
let clientUrl: string | null = null;

// Simple pub-sub so the app shell can display aggregate live connection status
const statusListeners = new Set<() => void>();
const activeChannelStatuses = new Map<string, RealtimeConnectionStatus>();

function notifyStatusListeners(): void {
  for (const listener of statusListeners) {
    listener();
  }
}

export function setChannelRealtimeStatus(channelId: string, status: RealtimeConnectionStatus | null): void {
  if (status === null) {
    activeChannelStatuses.delete(channelId);
  } else {
    activeChannelStatuses.set(channelId, status);
  }
  notifyStatusListeners();
}

export function getAggregateRealtimeStatus(): RealtimeConnectionStatus {
  const values = Array.from(activeChannelStatuses.values());
  if (values.length === 0) return 'disabled';
  if (values.includes('live')) return 'live';
  if (values.includes('connecting')) return 'connecting';
  if (values.includes('stale')) return 'stale';
  if (values.includes('error')) return 'error';
  return 'disabled';
}

export function subscribeRealtimeStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export async function fetchRealtimeConfig(): Promise<RealtimeConfigResponse> {
  if (!configPromise) {
    configPromise = apiRequest<RealtimeConfigResponse>('/realtime/config').catch(() => ({
      enabled: false,
      url: null,
      storage_enabled: false,
    }));
  }
  return configPromise;
}

export async function getRealtimeClient(): Promise<RealtimeClient | null> {
  const cfg = await fetchRealtimeConfig();
  const envUrl = (import.meta.env.VITE_NEON_REALTIME_URL as string | undefined)?.trim() || '';
  const url = cfg.enabled ? cfg.url || envUrl : '';
  if (!cfg.enabled || !url) {
    return null;
  }
  if (!clientInstance || clientUrl !== url) {
    clientInstance = createRealtimeClient({ url });
    clientUrl = url;
  }
  return clientInstance;
}

export async function fetchSealedQuery<Row = Record<string, unknown>>(
  queryName: RealtimeQueryName
): Promise<SealedLiveQuery<Row>> {
  const res = await apiRequest<{ sealed: SealedLiveQuery<Row> }>('/realtime/seal', {
    method: 'POST',
    body: { query: queryName },
  });
  return res.sealed;
}

/**
 * Tears down cached Realtime config and client on sign-out or staff switch
 * so no previous user's subscriptions or rows persist across sessions.
 */
export function resetRealtimeClient(): void {
  configPromise = null;
  clientInstance = null;
  clientUrl = null;
  activeChannelStatuses.clear();
  notifyStatusListeners();
}
