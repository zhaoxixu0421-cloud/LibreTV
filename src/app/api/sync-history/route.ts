import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getStore } from '@netlify/blobs';
import { fetch as undiciFetch } from 'undici';
import { guardRequest } from '@/lib/api-guard';
import { usernameFromCookieHeader } from '@/lib/auth';
import type { HistoryEntry, ProgressEntry } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STORE_NAME = 'libretv-user-sync';
const MAX_HISTORY = 100;
const MAX_PROGRESS = 300;
const BLOB_TIMEOUT_MS = 8000;

function getSyncStore() {
  return getStore({
    name: STORE_NAME,
    consistency: 'strong',
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), BLOB_TIMEOUT_MS);
      const opts = { ...(init || {}), signal: ctrl.signal } as Parameters<typeof undiciFetch>[1];
      return undiciFetch(input as Parameters<typeof undiciFetch>[0], opts).finally(() =>
        clearTimeout(timer)
      ) as unknown as Promise<Response>;
    }) as typeof fetch,
  });
}

interface SyncPayload {
  history: HistoryEntry[];
  progress: ProgressEntry[];
  updatedAt: number;
}

function userBlobKey(username: string): string {
  const hash = crypto.createHash('sha256').update(username).digest('hex').slice(0, 32);
  return `user-${hash}`;
}

function sanitizeHistory(items: unknown): HistoryEntry[] {
  if (!Array.isArray(items)) return [];
  const out: HistoryEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const h = raw as Partial<HistoryEntry>;
    if (typeof h.id !== 'string' || !h.id || typeof h.sourceKey !== 'string' || typeof h.vodId !== 'string' || typeof h.title !== 'string') {
      continue;
    }
    out.push({
      id: h.id,
      sourceKey: h.sourceKey,
      sourceUrl: typeof h.sourceUrl === 'string' ? h.sourceUrl : undefined,
      vodId: h.vodId,
      title: h.title,
      pic: typeof h.pic === 'string' ? h.pic : undefined,
      episodeIndex: Number.isFinite(h.episodeIndex) ? Number(h.episodeIndex) : 0,
      totalEpisodes: Number.isFinite(h.totalEpisodes) ? Number(h.totalEpisodes) : 0,
      playbackPosition: Number.isFinite(h.playbackPosition) ? Number(h.playbackPosition) : 0,
      duration: Number.isFinite(h.duration) ? Number(h.duration) : 0,
      timestamp: Number.isFinite(h.timestamp) ? Number(h.timestamp) : Date.now(),
    });
  }
  out.sort((a, b) => b.timestamp - a.timestamp);
  return out.slice(0, MAX_HISTORY);
}

function sanitizeProgress(items: unknown): ProgressEntry[] {
  if (!Array.isArray(items)) return [];
  const out: ProgressEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Partial<ProgressEntry>;
    if (typeof p.key !== 'string' || !p.key) continue;
    out.push({
      key: p.key,
      position: Number.isFinite(p.position) ? Number(p.position) : 0,
      duration: Number.isFinite(p.duration) ? Number(p.duration) : 0,
      updatedAt: Number.isFinite(p.updatedAt) ? Number(p.updatedAt) : Date.now(),
    });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, MAX_PROGRESS);
}

function mergeHistory(a: HistoryEntry[], b: HistoryEntry[]): HistoryEntry[] {
  const map = new Map<string, HistoryEntry>();
  for (const item of [...a, ...b]) {
    const prev = map.get(item.id);
    if (!prev || item.timestamp > prev.timestamp) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values())
    .sort((x, y) => y.timestamp - x.timestamp)
    .slice(0, MAX_HISTORY);
}

function mergeProgress(a: ProgressEntry[], b: ProgressEntry[]): ProgressEntry[] {
  const map = new Map<string, ProgressEntry>();
  for (const item of [...a, ...b]) {
    const prev = map.get(item.key);
    if (!prev || item.updatedAt > prev.updatedAt) {
      map.set(item.key, item);
    }
  }
  return Array.from(map.values())
    .sort((x, y) => y.updatedAt - x.updatedAt)
    .slice(0, MAX_PROGRESS);
}

async function readCloud(username: string): Promise<{ available: boolean; error?: string; data: SyncPayload }> {
  try {
    const store = getSyncStore();
    const raw = (await store.get(userBlobKey(username), { type: 'json' })) as Partial<SyncPayload> | null;
    if (!raw) {
      return { available: true, data: { history: [], progress: [], updatedAt: 0 } };
    }
    return {
      available: true,
      data: {
        history: sanitizeHistory(raw.history),
        progress: sanitizeProgress(raw.progress),
        updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : 0,
      },
    };
  } catch (err) {
    return {
      available: false,
      error: err instanceof Error ? err.message : String(err),
      data: { history: [], progress: [], updatedAt: 0 },
    };
  }
}

async function writeCloud(username: string, data: SyncPayload): Promise<{ ok: boolean; error?: string }> {
  try {
    const store = getSyncStore();
    await store.setJSON(userBlobKey(username), data);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;

  const username = usernameFromCookieHeader(req.headers.get('cookie'));
  if (!username) {
    return NextResponse.json({ synced: false, reason: 'no-username', history: [], progress: [], updatedAt: 0 });
  }

  const res = await readCloud(username);
  return NextResponse.json({
    synced: res.available,
    ...(res.error ? { reason: res.error } : {}),
    username,
    ...res.data,
  });
}

export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;

  const username = usernameFromCookieHeader(req.headers.get('cookie'));
  if (!username) {
    return NextResponse.json({ synced: false, reason: 'no-username', history: [], progress: [], updatedAt: 0 });
  }

  let body: { history?: unknown; progress?: unknown; mode?: 'merge' | 'replace' };
  try {
    body = (await req.json()) as { history?: unknown; progress?: unknown; mode?: 'merge' | 'replace' };
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }

  const incomingHistory = sanitizeHistory(body.history);
  const incomingProgress = sanitizeProgress(body.progress);
  const mode = body.mode === 'replace' ? 'replace' : 'merge';

  const existing = await readCloud(username);
  if (!existing.available) {
    return NextResponse.json({
      synced: false,
      reason: existing.error || 'blobs-unavailable',
      history: incomingHistory,
      progress: incomingProgress,
      updatedAt: Date.now(),
    });
  }

  const nextData: SyncPayload =
    mode === 'replace'
      ? {
          history: incomingHistory,
          progress: incomingProgress,
          updatedAt: Date.now(),
        }
      : {
          history: mergeHistory(existing.data.history, incomingHistory),
          progress: mergeProgress(existing.data.progress, incomingProgress),
          updatedAt: Date.now(),
        };

  const wr = await writeCloud(username, nextData);
  return NextResponse.json({
    synced: wr.ok,
    ...(wr.error ? { reason: wr.error } : {}),
    username,
    ...nextData,
  });
}
