import {
  BidirectionalSyncCoordinator,
  createSupabaseSyncTransport,
  type BidirectionalSyncReport,
  type SyncStatus,
} from '@agre/shared';
import { getDesktopDatabase, isTauriRuntime } from '../db';
import { supabase } from '../lib/supabase';

const DEVICE_ID_STORAGE_KEY = 'agre-billing-desktop-device-id';

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const generated = `desktop-${
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().slice(0, 8)
        : Date.now().toString(36)
    }`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return 'desktop-local';
  }
}

let coordinator: BidirectionalSyncCoordinator | null = null;
let periodicTimer: number | null = null;
let activeTrigger: (() => void) | null = null;
let activeOfflineHandler: (() => void) | null = null;

export async function getDesktopSyncCoordinator(
  onStatusChange?: (status: SyncStatus) => void
): Promise<BidirectionalSyncCoordinator | null> {
  if (!isTauriRuntime()) return null;
  if (!coordinator) {
    const db = await getDesktopDatabase();
    const transport = createSupabaseSyncTransport(supabase, { requireAuth: false });
    coordinator = new BidirectionalSyncCoordinator({
      deviceId: getOrCreateDeviceId(),
      db,
      transport,
      onStatusChange,
    });
    coordinator.setOnlineStatus(typeof navigator !== 'undefined' ? navigator.onLine : true);
  } else if (onStatusChange) {
    coordinator.setStatusListener(onStatusChange);
  }
  return coordinator;
}

export async function runDesktopSync(
  companyId: string,
  onStatusChange?: (status: SyncStatus) => void
): Promise<BidirectionalSyncReport> {
  const c = await getDesktopSyncCoordinator(onStatusChange);
  if (!c) {
    return {
      status: 'pending',
      pushed: 0,
      pulled: 0,
      failed: 0,
      conflicts: 0,
      lastSyncedAt: null,
      error: 'Local SQLite sync is only active inside the Tauri desktop app.',
    };
  }
  c.setOnlineStatus(typeof navigator !== 'undefined' ? navigator.onLine : true);
  return c.runSync(companyId);
}

/**
 * Start active-window synchronization listeners (startup, reconnect, periodic 60s).
 * Properly detaches listeners and timers on cleanup.
 */
export function startDesktopSyncLoop(
  getCompanyId: () => string | null,
  onStatusChange?: (status: SyncStatus) => void
): () => void {
  if (!isTauriRuntime()) return () => undefined;

  const trigger = () => {
    const companyId = getCompanyId();
    if (companyId) {
      void runDesktopSync(companyId, onStatusChange);
    }
  };
  const onOffline = () => {
    coordinator?.setOnlineStatus(false);
    onStatusChange?.('pending');
  };

  if (typeof window !== 'undefined') {
    if (activeTrigger) window.removeEventListener('online', activeTrigger);
    if (activeOfflineHandler) window.removeEventListener('offline', activeOfflineHandler);
    activeTrigger = trigger;
    activeOfflineHandler = onOffline;
    window.addEventListener('online', trigger);
    window.addEventListener('offline', onOffline);
  }

  trigger();

  if (periodicTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(periodicTimer);
  }
  if (typeof window !== 'undefined') {
    periodicTimer = window.setInterval(trigger, 60_000);
  }

  return () => {
    if (typeof window !== 'undefined') {
      if (activeTrigger === trigger) {
        window.removeEventListener('online', trigger);
        activeTrigger = null;
      }
      if (activeOfflineHandler === onOffline) {
        window.removeEventListener('offline', onOffline);
        activeOfflineHandler = null;
      }
      if (periodicTimer !== null) {
        window.clearInterval(periodicTimer);
        periodicTimer = null;
      }
    }
  };
}
