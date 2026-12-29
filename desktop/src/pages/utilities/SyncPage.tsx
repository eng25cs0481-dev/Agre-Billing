import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Monitor, AlertTriangle, CheckCircle2, Wifi, WifiOff } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { getDesktopDatabase, isTauriRuntime } from '../../db';
import { runDesktopSync } from '../../sync/desktopSync';
import type { LocalSyncConflictRow, LocalSyncQueueRow } from '@agre/shared/db';

export default function SyncPage() {
  const company = useAppStore((s) => s.company);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const [lastPulled, setLastPulled] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [failedItems, setFailedItems] = useState<LocalSyncQueueRow[]>([]);
  const [conflicts, setConflicts] = useState<LocalSyncConflictRow[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const db = await getDesktopDatabase();
      const [stats, failed, conflictRows] = await Promise.all([
        db.getSyncStats(),
        db.listFailedSyncItems(20),
        db.listUnresolvedConflicts(),
      ]);
      setPendingCount(stats.pendingCount);
      setFailedCount(stats.failedCount);
      setFailedItems(failed);
      setConflicts(conflictRows);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to read local sync queue.');
    }
  }, []);

  useEffect(() => {
    loadStats();
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [loadStats]);

  const handleSyncNow = async () => {
    if (!company?.id) {
      setErrorMessage('Please select a company before synchronizing.');
      return;
    }
    setIsSyncing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const report = await runDesktopSync(company.id);
      setLastPulled(report.pulled);
      if (report.lastSyncedAt) {
        setLastSyncTime(new Date(report.lastSyncedAt).toLocaleString());
      }
      if (report.error) {
        setErrorMessage(report.error);
      } else if (report.status === 'pending') {
        setStatusMessage(
          `Uploaded ${report.pushed}, downloaded ${report.pulled}. More pending records remain in queue.`
        );
      } else if (report.status === 'failed') {
        setErrorMessage(
          `${report.failed} operation(s) failed during sync. Review Failed Operations below and retry.`
        );
      } else {
        setStatusMessage(
          `Sync complete: ${report.pushed} uploaded, ${report.pulled} downloaded` +
            (report.conflicts > 0 ? `, ${report.conflicts} conflict(s) need review.` : '.')
        );
      }
    } finally {
      setIsSyncing(false);
      await loadStats();
    }
  };

  const handleRetryFailed = async () => {
    if (!isTauriRuntime()) return;
    try {
      const db = await getDesktopDatabase();
      await db.resetFailedSyncItemsForRetry();
      await loadStats();
      await handleSyncNow();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to reset failed sync items.');
    }
  };

  const handleResolveConflict = async (
    conflict: LocalSyncConflictRow,
    action: 'mark_reviewed' | 'requeue_local'
  ) => {
    if (!isTauriRuntime()) return;
    const label =
      action === 'requeue_local'
        ? `Re-queue local version of ${conflict.table_name} (${conflict.record_id}) for sync?`
        : `Mark conflict on ${conflict.table_name} (${conflict.record_id}) as reviewed without overwriting cloud data?`;
    if (!window.confirm(label)) return;
    try {
      const db = await getDesktopDatabase();
      await db.resolveConflict(conflict.id, action);
      setStatusMessage(
        action === 'requeue_local'
          ? 'Conflict resolved and local record re-queued for synchronization.'
          : 'Conflict marked as reviewed. Existing financial record was preserved.'
      );
      await loadStats();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to resolve conflict.');
    }
  };

  return (
    <div className="tp-voucher-frame">
      <div className="tp-voucher-top-info" style={{ alignItems: 'center', padding: '8px 16px', background: '#e1eff8' }}>
        <div style={{ fontSize: 16, fontWeight: 'bold', color: '#0c3c78' }}>
          Offline Synchronization
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {failedCount > 0 && (
            <button className="tp-btn" onClick={handleRetryFailed} disabled={isSyncing}>
              Retry Failed ({failedCount})
            </button>
          )}
          <button
            className="tp-btn primary"
            onClick={handleSyncNow}
            disabled={isSyncing}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <RefreshCw size={14} className={isSyncing ? 'spin' : ''} />
            {isSyncing ? 'Syncing...' : 'Sync Now'}
          </button>
        </div>
      </div>

      <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }}>
        {!isTauriRuntime() && (
          <div style={{ padding: '10px 12px', background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', fontSize: 12 }}>
            Browser preview mode: persistent SQLite sync queue runs inside the Tauri desktop app.
          </div>
        )}

        {errorMessage && (
          <div style={{ padding: '10px 12px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} /> {errorMessage}
          </div>
        )}

        {statusMessage && (
          <div style={{ padding: '10px 12px', background: '#ecfdf5', border: '1px solid #6ee7b7', color: '#065f46', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={15} /> {statusMessage}
          </div>
        )}

        {/* Sync Summary Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '12px' }}>
          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px' }}>
            <div style={{ fontSize: 10.5, color: '#374151', textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
              Connection
            </div>
            <div style={{ fontSize: 15, color: isOnline ? '#059669' : '#dc2626', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6 }}>
              {isOnline ? <Wifi size={15} /> : <WifiOff size={15} />}
              {isOnline ? 'Online' : 'Offline'}
            </div>
            <div style={{ fontSize: 10.5, color: '#4b5563', marginTop: 4 }}>
              {lastSyncTime ? `Last sync: ${lastSyncTime}` : 'Not synced yet'}
            </div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px' }}>
            <div style={{ fontSize: 10.5, color: '#374151', textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
              Pending Uploads
            </div>
            <div style={{ fontSize: 20, color: '#0c3c78', fontWeight: 'bold' }}>{pendingCount}</div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px' }}>
            <div style={{ fontSize: 10.5, color: '#374151', textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
              Last Downloaded
            </div>
            <div style={{ fontSize: 20, color: '#0c3c78', fontWeight: 'bold' }}>{lastPulled}</div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px' }}>
            <div style={{ fontSize: 10.5, color: '#374151', textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
              Failed Operations
            </div>
            <div style={{ fontSize: 20, color: failedCount > 0 ? '#dc2626' : '#059669', fontWeight: 'bold' }}>
              {failedCount}
            </div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px' }}>
            <div style={{ fontSize: 10.5, color: '#374151', textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
              Conflicts to Review
            </div>
            <div style={{ fontSize: 20, color: conflicts.length > 0 ? '#d97706' : '#059669', fontWeight: 'bold' }}>
              {conflicts.length}
            </div>
          </div>
        </div>

        {/* Conflicts requiring review */}
        {conflicts.length > 0 && (
          <div>
            <div className="tp-gateway-section-title" style={{ display: 'inline-block', marginBottom: '6px', border: 'none', background: 'transparent', padding: 0, color: '#b45309' }}>
              Conflicts Requiring Manual Review ({conflicts.length})
            </div>
            <div className="tp-table-wrap" style={{ margin: 0, borderTop: '2px solid #d97706' }}>
              <table className="tp-table">
                <thead>
                  <tr>
                    <th>Table</th>
                    <th>Record ID</th>
                    <th>Reason</th>
                    <th>Strategy</th>
                    <th style={{ width: 210 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {conflicts.map((c) => (
                    <tr key={c.id}>
                      <td>{c.table_name}</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{c.record_id}</td>
                      <td>{c.reason}</td>
                      <td>{c.resolution}</td>
                      <td style={{ display: 'flex', gap: 6 }}>
                        <button className="tp-btn" style={{ fontSize: 10.5, padding: '2px 6px' }} onClick={() => handleResolveConflict(c, 'mark_reviewed')}>
                          Mark Reviewed
                        </button>
                        <button className="tp-btn primary" style={{ fontSize: 10.5, padding: '2px 6px' }} onClick={() => handleResolveConflict(c, 'requeue_local')}>
                          Re-queue Local
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Failed operations */}
        {failedItems.length > 0 && (
          <div>
            <div className="tp-gateway-section-title" style={{ display: 'inline-block', marginBottom: '6px', border: 'none', background: 'transparent', padding: 0, color: '#b91c1c' }}>
              Failed Operations ({failedItems.length})
            </div>
            <div className="tp-table-wrap" style={{ margin: 0, borderTop: '2px solid #dc2626' }}>
              <table className="tp-table">
                <thead>
                  <tr>
                    <th>Table</th>
                    <th>Action</th>
                    <th>Retries</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {failedItems.map((item) => (
                    <tr key={item.id}>
                      <td>{item.table_name}</td>
                      <td>{item.operation}</td>
                      <td>{item.retry_count}</td>
                      <td>{item.error || 'Unknown error'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Device info */}
        <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: '12px', fontSize: 11.5, color: '#334155', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Monitor size={15} color="#0c3c78" />
          <span>
            Automatic sync runs on startup, when internet reconnects, and periodically while this window is open. Financial records never silently overwrite conflicting cloud entries.
          </span>
        </div>
      </div>
    </div>
  );
}
