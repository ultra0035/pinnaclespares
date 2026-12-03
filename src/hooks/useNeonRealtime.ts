import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MaterializedLiveQuerySubscription } from '@neon/realtime/client';
import { ApiError } from '../lib/api';
import {
  fetchSealedQuery,
  getAggregateRealtimeStatus,
  getRealtimeClient,
  setChannelRealtimeStatus,
  subscribeRealtimeStatus,
  type RealtimeConnectionStatus,
  type RealtimeQueryName,
} from '../lib/realtime';

interface UseRealtimeSignalOptions {
  enabled?: boolean;
  onUpdate: () => void;
  debounceMs?: number;
}

let channelCounter = 0;

/**
 * Subscribes to a server-sealed Neon Realtime query and invokes `onUpdate`
 * whenever live database changes arrive after the initial snapshot.
 * Automatically renews short-lived sealed queries and stops cleanly on 401/logout.
 * Gracefully no-ops when Neon Realtime is not configured.
 */
export function useRealtimeSignal(
  queryName: RealtimeQueryName,
  { enabled = true, onUpdate, debounceMs = 250 }: UseRealtimeSignalOptions
): RealtimeConnectionStatus {
  const [status, setStatus] = useState<RealtimeConnectionStatus>('disabled');
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const channelIdRef = useRef<string>('');
  if (!channelIdRef.current) {
    channelCounter += 1;
    channelIdRef.current = `${queryName}:${channelCounter}`;
  }

  useEffect(() => {
    const channelId = channelIdRef.current;
    if (!enabled) {
      setStatus('disabled');
      setChannelRealtimeStatus(channelId, null);
      return;
    }

    let cancelled = false;
    let subscription: MaterializedLiveQuerySubscription<Record<string, unknown>> | null = null;
    let renewTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let hasReceivedInitial = false;

    const updateStatus = (next: RealtimeConnectionStatus) => {
      if (cancelled) return;
      setStatus(next);
      setChannelRealtimeStatus(channelId, next);
    };

    const scheduleRenewal = (expiresAt: number) => {
      if (renewTimer) clearTimeout(renewTimer);
      if (cancelled) return;
      const delayMs = Math.max(5_000, expiresAt - Date.now() - 10_000);
      renewTimer = setTimeout(async () => {
        if (cancelled || !subscription) return;
        try {
          const fresh = await fetchSealedQuery(queryName);
          if (cancelled || !subscription) return;
          subscription.renew(fresh);
          scheduleRenewal(fresh.expiresAt);
        } catch (err: unknown) {
          // Stop renewing immediately if session expired (401)
          if (err instanceof ApiError && err.status === 401) {
            updateStatus('disabled');
            return;
          }
          // Retry after short backoff while subscription stays alive
          if (!cancelled) {
            renewTimer = setTimeout(() => scheduleRenewal(Date.now() + 15_000), 3_000);
          }
        }
      }, delayMs);
    };

    const start = async () => {
      try {
        const client = await getRealtimeClient();
        if (cancelled || !client) {
          updateStatus('disabled');
          return;
        }
        updateStatus('connecting');
        const sealed = await fetchSealedQuery(queryName);
        if (cancelled) return;

        subscription = client.subscribe(sealed);
        scheduleRenewal(sealed.expiresAt);

        subscription.onStateChange((state) => {
          if (cancelled) return;
          if (state.status === 'live') {
            updateStatus('live');
          } else if (state.status === 'stale') {
            updateStatus('stale');
          } else if (state.status === 'error') {
            updateStatus('error');
          } else {
            updateStatus('connecting');
          }
        });

        subscription.onChange(() => {
          if (cancelled) return;
          if (!hasReceivedInitial) {
            hasReceivedInitial = true;
            return;
          }
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (!cancelled) {
              onUpdateRef.current();
            }
          }, debounceMs);
        });
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 401) {
          updateStatus('disabled');
          return;
        }
        updateStatus('error');
      }
    };

    start();

    return () => {
      cancelled = true;
      if (renewTimer) clearTimeout(renewTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (subscription) {
        try {
          subscription.unsubscribe();
        } catch {
          // ignore cleanup error
        }
      }
      setChannelRealtimeStatus(channelId, null);
    };
  }, [queryName, enabled, debounceMs]);

  return status;
}

export function useRealtimeStatus(): RealtimeConnectionStatus {
  return useSyncExternalStore(
    subscribeRealtimeStatus,
    getAggregateRealtimeStatus,
    () => 'disabled'
  );
}
