'use client';

import { db, MAX_HISTORY, type HistoryEntry, type ProgressEntry } from './db';

interface SyncResponse {
  synced: boolean;
  username?: string;
  history: HistoryEntry[];
  progress: ProgressEntry[];
  updatedAt: number;
}

let activeUsername: string | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMode: 'merge' | 'replace' = 'merge';
let inflight: Promise<boolean> | null = null;

export function setSyncUsername(username: string | null): void {
  activeUsername = username ? username.trim().toLowerCase() : null;
}

export function getSyncUsername(): string | null {
  return activeUsername;
}

async function applyCloudData(data: SyncResponse, replaceLocal: boolean): Promise<void> {
  if (!data.synced) return;
  const cloudHistory = Array.isArray(data.history) ? data.history : [];
  const cloudProgress = Array.isArray(data.progress) ? data.progress : [];

  await db.transaction('rw', db.history, db.progress, async () => {
    if (replaceLocal) {
      await db.history.clear();
      await db.progress.clear();
      if (cloudHistory.length > 0) await db.history.bulkPut(cloudHistory.slice(0, MAX_HISTORY));
      if (cloudProgress.length > 0) await db.progress.bulkPut(cloudProgress);
      return;
    }

    for (const item of cloudHistory) {
      const local = await db.history.get(item.id);
      if (!local || item.timestamp > local.timestamp) {
        await db.history.put(item);
      }
    }
    const count = await db.history.count();
    if (count > MAX_HISTORY) {
      const oldest = await db.history.orderBy('timestamp').limit(count - MAX_HISTORY).toArray();
      await db.history.bulkDelete(oldest.map((o) => o.id));
    }

    for (const p of cloudProgress) {
      const local = await db.progress.get(p.key);
      if (!local || p.updatedAt > local.updatedAt) {
        await db.progress.put(p);
      }
    }
  });
}

async function runSync(mode: 'merge' | 'replace'): Promise<boolean> {
  if (!activeUsername) return false;
  try {
    const [history, progress] = await Promise.all([
      db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(),
      db.progress.toArray(),
    ]);
    const res = await fetch('/api/sync-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ history, progress, mode }),
      keepalive: mode === 'replace',
    });
    if (!res.ok) return false;
    const data = (await res.json()) as SyncResponse;
    if (mode === 'merge') {
      await applyCloudData(data, false);
    }
    return Boolean(data.synced);
  } catch {
    return false;
  }
}

/** 双向合并同步：将本机与云端按时间戳取最新并写回双端 */
export function syncHistoryNow(): Promise<boolean> {
  if (!activeUsername) return Promise.resolve(false);
  if (inflight) return inflight;
  inflight = runSync('merge').finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 切换账号后拉取新账号云端记录并替换本地显示 */
export async function pullAccountHistoryFromCloud(): Promise<boolean> {
  if (!activeUsername) return false;
  try {
    const res = await fetch('/api/sync-history', { method: 'GET' });
    if (!res.ok) return false;
    const data = (await res.json()) as SyncResponse;
    if (!data.synced) return false;
    if (data.history.length > 0 || data.progress.length > 0) {
      await applyCloudData(data, false);
    }
    return await syncHistoryNow();
  } catch {
    return false;
  }
}

/** 防抖推送：播放进度防抖 2.5s；删除/清空立即推送 replace */
export function scheduleCloudPush(mode: 'merge' | 'replace' = 'merge'): void {
  if (typeof window === 'undefined' || !activeUsername) return;
  if (mode === 'replace') {
    pendingMode = 'replace';
  }
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  const delay = mode === 'replace' ? 150 : 2500;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const m = pendingMode;
    pendingMode = 'merge';
    void runSync(m);
  }, delay);
}
