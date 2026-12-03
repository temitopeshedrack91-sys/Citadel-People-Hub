/**
 * Citadel Realtime Synchronization Service
 *
 * Supports two transports seamlessly:
 * 1. Laravel SSE Stream (/api/v1/realtime/stream) + incremental polling fallback + BroadcastChannel.
 * 2. Supabase Realtime Postgres Changes WebSocket when running directly against Supabase / unit tests.
 */

import { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { supabase } from '../utils/supabase/client';
import {
  getLaravelAccessToken,
  getLaravelApiBaseUrl,
  isLaravelApiConfigured,
  requestLaravelData,
} from './laravelClient';
import { canUseSupabaseDirectAccess, shouldUseLaravelBackend } from '../utils/authMode';

export type RealtimeTable =
  | 'employees'
  | 'leave_requests'
  | 'leave_balances'
  | 'attendance_records'
  | 'notifications'
  | 'documents'
  | 'entities'
  | 'departments'
  | 'tasks'
  | 'audit_logs'
  | 'kpis'
  | 'performance_reviews'
  | 'onboarding_journeys'
  | 'onboarding_checklist_templates'
  | 'offboarding_requests'
  | 'payroll_runs'
  | 'payroll_items'
  | 'employee_loans'
  | 'salary_templates'
  | 'claim_requests'
  | 'team_notes'
  | 'timesheets'
  | 'profile_change_requests'
  | 'employee_lifecycle_events'
  | 'holidays'
  | 'shifts'
  | 'overtimes'
  | 'hrm_settings'
  | 'leave_categories';

export type RealtimeEventType = 'INSERT' | 'UPDATE' | 'DELETE' | '*';

export type RealtimeCallback<T extends { [key: string]: any } = { [key: string]: any }> = (
  payload: RealtimePostgresChangesPayload<T>
) => void;

interface ChannelSubscriptionState {
  channel: RealtimeChannel | null;
  subscribers: Map<RealtimeCallback<any>, RealtimeEventType>;
  reconnectAttempts: number;
  reconnectTimer?: ReturnType<typeof setTimeout> | null;
  status: 'SUBSCRIBED' | 'TIMED_OUT' | 'CHANNEL_ERROR' | 'CLOSED' | 'CONNECTING';
}

interface RealtimeEventItem {
  id: number;
  table: string;
  eventType: string;
  recordId: string | null;
  payload: Record<string, any>;
  createdAt: string | null;
}

class RealtimeSyncManager {
  private channels = new Map<string, ChannelSubscriptionState>();
  private readonly maxReconnectAttempts = 5;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private sseAbortController: AbortController | null = null;
  private sseConnecting = false;
  private sseConnected = false;
  private sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEventId: number | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private localMutationListenerBound = false;
  private pollingInFlight = false;
  private lastPollAt = 0;

  private isSseEnabled(): boolean {
    return import.meta.env.VITE_REALTIME_SSE !== 'false';
  }

  private shouldUseLaravelRealtime(): boolean {
    if (import.meta.env.MODE === 'test') {
      return isLaravelApiConfigured();
    }
    return shouldUseLaravelBackend(import.meta.env.PROD, isLaravelApiConfigured());
  }

  private shouldUseSupabaseRealtime(useLaravel: boolean): boolean {
    if (useLaravel) return false;
    if (import.meta.env.MODE === 'test') return true;
    return canUseSupabaseDirectAccess(
      import.meta.env.DEV,
      useLaravel,
      import.meta.env.VITE_ENABLE_SUPABASE_DIRECT_DEV_ACCESS === 'true'
    );
  }

  public subscribe<T extends { [key: string]: any } = { [key: string]: any }>(
    table: RealtimeTable,
    callback: RealtimeCallback<T>,
    event: RealtimeEventType = '*'
  ): () => void {
    const channelKey = `realtime:${table}`;
    const useLaravel = this.shouldUseLaravelRealtime();
    const useSupabase = this.shouldUseSupabaseRealtime(useLaravel);
    let state = this.channels.get(channelKey);

    if (!state) {
      state = useSupabase
        ? this.initSupabaseChannel(channelKey, table, event)
        : this.initLaravelChannel();
      this.channels.set(channelKey, state);
    }

    state.subscribers.set(callback, event);

    if (useLaravel) {
      this.ensureLaravelTransportStarted();
    } else {
      this.ensureLocalBroadcastBound();
    }

    return () => {
      const currentState = this.channels.get(channelKey);
      if (!currentState) return;

      currentState.subscribers.delete(callback);

      if (currentState.subscribers.size === 0) {
        if (currentState.reconnectTimer) {
          clearTimeout(currentState.reconnectTimer);
          currentState.reconnectTimer = null;
        }
        if (currentState.channel) {
          try {
            supabase.removeChannel(currentState.channel);
          } catch (err) {
            console.warn(`[RealtimeSync] Error removing channel ${channelKey}:`, err);
          }
        }
        this.channels.delete(channelKey);

        if (this.channels.size === 0) {
          this.teardownLaravelTransport();
        }
      }
    };
  }

  private initLaravelChannel(): ChannelSubscriptionState {
    return {
      channel: null,
      subscribers: new Map(),
      reconnectAttempts: 0,
      status: 'SUBSCRIBED',
    };
  }

  private ensureLocalBroadcastBound(): void {
    if (typeof window === 'undefined') return;

    if (!this.localMutationListenerBound) {
      window.addEventListener('citadel:local-mutation', this.handleLocalOrBroadcastEvent as EventListener);
      window.addEventListener('citadel:auth-changed', this.handleAuthChanged);
      window.addEventListener('focus', this.handleWindowFocus);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.localMutationListenerBound = true;
    }

    if (!this.broadcastChannel && 'BroadcastChannel' in window) {
      try {
        this.broadcastChannel = new BroadcastChannel('citadel_realtime');
        this.broadcastChannel.onmessage = (ev: MessageEvent) => {
          const data = ev.data || {};
          if (data.table) {
            this.emitToTable(data.table, {
              eventType: data.eventType || 'UPDATE',
              new: data.payload || {},
              old: {},
            } as any);
          }
        };
      } catch {}
    }
  }

  private ensureLaravelTransportStarted(): void {
    if (typeof window === 'undefined') return;

    this.ensureLocalBroadcastBound();

    if (this.isSseEnabled()) {
      this.connectSseStream();
    } else {
      this.closeSseStream();
    }

    if (!this.pollTimer) {
      void this.pollLaravelEventsNow(true);
      this.pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        // When SSE is healthy, polling acts only as a lightweight fallback sync
        if (!this.sseConnected) {
          void this.pollLaravelEventsNow();
        }
      }, 2000);
    }
  }

  private connectSseStream(): void {
    if (!this.isSseEnabled() || typeof window === 'undefined' || typeof fetch !== 'function') {
      this.closeSseStream();
      return;
    }
    const token = getLaravelAccessToken();
    const apiBase = getLaravelApiBaseUrl();
    if (!token || !apiBase || this.channels.size === 0) {
      this.closeSseStream();
      return;
    }
    if (this.sseAbortController || this.sseConnecting) {
      return;
    }

    void this.openSseWithTicket(apiBase);
  }

  private async openSseWithTicket(apiBase: string): Promise<void> {
    if (this.sseConnecting || this.sseAbortController) {
      return;
    }
    this.sseConnecting = true;
    try {
      const ticketRes = await requestLaravelData<{ ticket: string }>('/realtime/ticket', {
        method: 'POST',
      });
      const ticket = ticketRes?.ticket;
      if (!ticket || !this.isSseEnabled() || this.channels.size === 0) {
        return;
      }
      if (this.sseAbortController) {
        return;
      }

      const streamUrl = `${apiBase}/api/v1/realtime/stream`;
      const controller = new AbortController();
      this.sseAbortController = controller;

      void (async () => {
        try {
          const response = await fetch(streamUrl, {
            headers: {
              'X-Realtime-Ticket': ticket,
              ...(this.lastEventId !== null ? { 'Last-Event-ID': String(this.lastEventId) } : {}),
              Accept: 'text/event-stream',
            },
            signal: controller.signal,
          });
          if (!response.ok || !response.body) throw new Error(`SSE unavailable (${response.status})`);
          this.sseConnected = true;

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let currentEvent = '';
          let currentId = '';
          let currentData = '';

          const dispatch = () => {
            if (currentEvent === 'change' && currentData) {
              try {
                const ev = JSON.parse(currentData) as RealtimeEventItem;
                const numericId = currentId ? Number(currentId) : (typeof ev.id === 'number' ? ev.id : null);
                if (numericId !== null) {
                  if (this.lastEventId !== null && numericId <= this.lastEventId) return;
                  this.lastEventId = numericId;
                }
                if (ev.table) {
                  this.emitToTable(ev.table, {
                    eventType: ev.eventType || 'UPDATE',
                    new: { id: ev.recordId, ...(ev.payload || {}) },
                    old: {},
                  } as any);
                }
              } catch {}
            } else if (currentEvent === 'connected') {
              const numericId = currentId ? Number(currentId) : null;
              if (numericId !== null && this.lastEventId === null) {
                this.lastEventId = numericId;
              }
              this.sseConnected = true;
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary = buffer.indexOf('\n\n');
            while (boundary >= 0) {
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              currentEvent = '';
              currentId = '';
              currentData = '';
              for (const line of block.split('\n')) {
                if (line.startsWith('event: ')) currentEvent = line.slice(7);
                if (line.startsWith('id: ')) currentId = line.slice(4);
                if (line.startsWith('data: ')) currentData += line.slice(6);
              }
              dispatch();
              boundary = buffer.indexOf('\n\n');
            }
          }
        } catch {
          if (this.sseAbortController === controller) {
            this.sseAbortController = null;
          }
          this.sseConnected = false;
          void this.pollLaravelEventsNow(true);
          if (!this.sseReconnectTimer && this.channels.size > 0 && getLaravelAccessToken()) {
            this.sseReconnectTimer = setTimeout(() => {
              this.sseReconnectTimer = null;
              this.connectSseStream();
            }, 3000);
          }
        }
      })();
    } catch {
      this.sseConnected = false;
    } finally {
      this.sseConnecting = false;
    }
  }

  private closeSseStream(): void {
    this.sseConnecting = false;
    this.sseConnected = false;
    if (this.sseReconnectTimer) {
      clearTimeout(this.sseReconnectTimer);
      this.sseReconnectTimer = null;
    }
    if (this.sseAbortController) {
      try {
        this.sseAbortController.abort();
      } catch {}
      this.sseAbortController = null;
    }
  }

  private handleAuthChanged = () => {
    if (getLaravelAccessToken()) {
      this.closeSseStream();
      if (this.isSseEnabled()) {
        this.connectSseStream();
      }
      void this.pollLaravelEventsNow(true);
    } else {
      this.closeSseStream();
      this.lastEventId = null;
    }
  };

  private teardownLaravelTransport(): void {
    this.closeSseStream();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {}
      this.broadcastChannel = null;
    }
    if (this.localMutationListenerBound && typeof window !== 'undefined') {
      window.removeEventListener('citadel:local-mutation', this.handleLocalOrBroadcastEvent as EventListener);
      window.removeEventListener('citadel:auth-changed', this.handleAuthChanged);
      window.removeEventListener('focus', this.handleWindowFocus);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.localMutationListenerBound = false;
    }
    this.lastEventId = null;
    this.lastPollAt = 0;
  }

  private handleWindowFocus = () => {
    void this.pollLaravelEventsNow();
  };

  private handleLocalOrBroadcastEvent = (event: CustomEvent<{ table: string; eventType: string }>) => {
    const detail = event.detail;
    if (!detail?.table) return;
    this.emitToTable(detail.table, {
      eventType: detail.eventType || 'UPDATE',
      new: {},
      old: {},
    } as any);
  };

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      if (this.isSseEnabled()) {
        this.connectSseStream();
      }
      void this.pollLaravelEventsNow();
    }
  };

  private pollLaravelEventsNow = async (force = false) => {
    if (this.pollingInFlight || this.channels.size === 0 || !getLaravelAccessToken()) return;
    const now = Date.now();
    if (!force && now - this.lastPollAt < 1500) return;
    this.lastPollAt = now;
    this.pollingInFlight = true;
    try {
      const previousLastId = this.lastEventId;
      const query = previousLastId !== null ? `?since=${previousLastId}` : '';
      const res = await requestLaravelData<{ latestId: number; events: RealtimeEventItem[] }>(
        `/realtime/events${query}`
      );
      const events = Array.isArray(res?.events) ? res.events : [];
      if (previousLastId === null && !this.sseConnected && typeof res?.latestId === 'number') {
        this.lastEventId = res.latestId;
      }
      for (const ev of events) {
        if (typeof ev.id === 'number') {
          if (previousLastId !== null && ev.id <= previousLastId) {
            continue;
          }
          this.lastEventId = Math.max(this.lastEventId ?? 0, ev.id);
        }
        if (ev.table) {
          this.emitToTable(ev.table, {
            eventType: ev.eventType || 'UPDATE',
            new: { id: ev.recordId, ...(ev.payload || {}) },
            old: {},
          } as any);
        }
      }
    } catch {
      // Transient polling errors are ignored and retried on next tick
    } finally {
      this.pollingInFlight = false;
    }
  };

  private emitToTable(table: string, payload: RealtimePostgresChangesPayload<any>): void {
    const channelKey = `realtime:${table}`;
    const state = this.channels.get(channelKey);
    if (!state) return;

    const incomingType = String((payload as any)?.eventType || '').toUpperCase();

    state.subscribers.forEach((subscribedEvent, cb) => {
      if (subscribedEvent !== '*' && incomingType && subscribedEvent.toUpperCase() !== incomingType) {
        return;
      }
      try {
        cb(payload);
      } catch (cbErr) {
        console.error(`[RealtimeSync] Callback error for ${table}:`, cbErr);
      }
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('citadel:realtime-change', {
          detail: { table, payload },
        })
      );
    }
  }

  private initSupabaseChannel(
    channelKey: string,
    table: RealtimeTable,
    event: RealtimeEventType
  ): ChannelSubscriptionState {
    const state: ChannelSubscriptionState = {
      channel: null,
      subscribers: new Map(),
      reconnectAttempts: 0,
      status: 'CONNECTING',
    };

    const setup = () => {
      const channel = supabase
        .channel(channelKey)
        .on(
          'postgres_changes' as any,
          { event, schema: 'public', table },
          (payload: RealtimePostgresChangesPayload<any>) => {
            const incomingType = String((payload as any)?.eventType || '').toUpperCase();
            state.subscribers.forEach((subscribedEvent, cb) => {
              if (
                subscribedEvent !== '*' &&
                incomingType &&
                subscribedEvent.toUpperCase() !== incomingType
              ) {
                return;
              }
              try {
                cb(payload);
              } catch (cbErr) {
                console.error(`[RealtimeSync] Callback error for ${table}:`, cbErr);
              }
            });

            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('citadel:realtime-change', {
                  detail: { table, payload },
                })
              );
            }
          }
        )
        .subscribe((status) => {
          state.status = status as any;

          if (status === 'SUBSCRIBED') {
            state.reconnectAttempts = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn(`[RealtimeSync] Channel ${channelKey} received status ${status}. Attempting reconnection...`);
            this.handleReconnect(channelKey, table, event);
          }
        });

      state.channel = channel;
    };

    setup();
    return state;
  }

  private handleReconnect(channelKey: string, table: RealtimeTable, event: RealtimeEventType) {
    const state = this.channels.get(channelKey);
    if (!state || state.subscribers.size === 0) return;

    if (import.meta.env.MODE === 'test' && !(supabase.channel as any)?._isMockFunction) {
      return;
    }

    if (state.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error(`[RealtimeSync] Max reconnection attempts reached for ${channelKey}.`);
      return;
    }

    state.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, state.reconnectAttempts), 15000);

    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
    }

    state.reconnectTimer = setTimeout(async () => {
      state.reconnectTimer = null;
      if (!this.channels.has(channelKey) || state.subscribers.size === 0) return;
      try {
        if (state.channel) {
          await supabase.removeChannel(state.channel);
        }
      } catch {}
      try {
        const fresh = this.initSupabaseChannel(channelKey, table, event);
        fresh.subscribers = state.subscribers;
        fresh.reconnectAttempts = state.reconnectAttempts;
        this.channels.set(channelKey, fresh);
      } catch (err) {
        console.warn(`[RealtimeSync] Reconnect error for ${channelKey}:`, err);
      }
    }, delay);
  }

  public getActiveSubscriptions(): Record<string, { subscribers: number; status: string }> {
    const info: Record<string, { subscribers: number; status: string }> = {};
    this.channels.forEach((state, key) => {
      info[key] = {
        subscribers: state.subscribers.size,
        status: state.status,
      };
    });
    return info;
  }
}

export const realtimeSync = new RealtimeSyncManager();
