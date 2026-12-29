import {
  BidirectionalSyncCoordinator,
  createSupabaseSyncTransport,
  generateDeviceId,
  type BidirectionalSyncReport,
  type SyncStatus,
} from '@agre/shared';
import { getMobileDatabase, isDeviceOnline, subscribeToConnectivity } from '../db';
import { supabase } from '../lib/supabase';

const DEVICE_META_KEY = '__mobile_device_identity__';
let coordinator: BidirectionalSyncCoordinator | null = null;

async function getOrCreateMobileDeviceId(): Promise<string> {
  const db = await getMobileDatabase();
  const rows = await db
    .getExecutor()
    .query<{ last_synced_at: string | null }>(
      `SELECT last_synced_at FROM sync_metadata WHERE device_id = ? AND table_name = ? LIMIT 1`,
      [DEVICE_META_KEY, 'device_id']
    );
  if (rows[0]?.last_synced_at) return rows[0].last_synced_at;
  const generated = `mobile-${generateDeviceId()}`;
  await db.setSyncCursor(DEVICE_META_KEY, 'device_id', generated);
  return generated;
}

export async function getMobileSyncCoordinator(
  onStatusChange?: (status: SyncStatus) => void
): Promise<BidirectionalSyncCoordinator> {
  if (!coordinator) {
    const db = await getMobileDatabase();
    const deviceId = await getOrCreateMobileDeviceId();
    const transport = createSupabaseSyncTransport(supabase, { requireAuth: false });
    coordinator = new BidirectionalSyncCoordinator({
      deviceId,
      db,
      transport,
      onStatusChange,
    });
  } else if (onStatusChange) {
    coordinator.setStatusListener(onStatusChange);
  }
  return coordinator;
}

export async function runMobileSync(
  companyId: string,
  onStatusChange?: (status: SyncStatus) => void
): Promise<BidirectionalSyncReport> {
  const online = await isDeviceOnline();
  const c = await getMobileSyncCoordinator(onStatusChange);
  c.setOnlineStatus(online);
  return c.runSync(companyId);
}

/**
 * Subscribe to connectivity changes and periodically sync while the app is active.
 */
export function startMobileSyncLoop(
  getCompanyId: () => string | null,
  onStatusChange?: (status: SyncStatus) => void
): () => void {
  const trigger = () => {
    const companyId = getCompanyId();
    if (companyId) {
      void runMobileSync(companyId, onStatusChange);
    }
  };

  trigger();
  const unsubscribe = subscribeToConnectivity((online) => {
    coordinator?.setOnlineStatus(online);
    if (online) trigger();
    else onStatusChange?.('pending');
  });
  const timer = setInterval(trigger, 60_000);

  return () => {
    unsubscribe();
    clearInterval(timer);
  };
}
