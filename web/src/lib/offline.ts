/**
 * Offline queue for mobile check-in/out and patrol scans.
 * Stored in IndexedDB (fallback: localStorage). Each item carries a client_ref (UUID)
 * so the server deduplicates retries (idempotent).
 */
import { api, ApiError } from './api';

export interface QueuedItem {
  id: string; // client_ref
  path: string;
  body: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

const DB = 'rsc-offline';
const STORE = 'queue';

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function all(): Promise<QueuedItem[]> {
  const db = await openDb();
  if (!db) return JSON.parse(localStorage.getItem(DB) ?? '[]');
  return new Promise((resolve) => {
    const r = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    r.onsuccess = () => resolve(r.result as QueuedItem[]);
    r.onerror = () => resolve([]);
  });
}

async function put(item: QueuedItem) {
  const db = await openDb();
  if (!db) {
    const list = (await all()).filter((x) => x.id !== item.id);
    localStorage.setItem(DB, JSON.stringify([...list, item]));
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function remove(id: string) {
  const db = await openDb();
  if (!db) {
    localStorage.setItem(DB, JSON.stringify((await all()).filter((x) => x.id !== id)));
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export const pendingCount = async () => (await all()).length;
export const listQueued = all;

export function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Try to send now; on network failure enqueue for later. Returns {queued:true} if stored offline. */
export async function sendOrQueue(path: string, body: Record<string, unknown>): Promise<{ queued: boolean; data?: unknown }> {
  const id = (body.client_ref as string) ?? uuid();
  const payload = { ...body, client_ref: id, captured_at: body.captured_at ?? new Date().toISOString() };
  try {
    const res = await api(path, { method: 'POST', body: payload });
    return { queued: false, data: res };
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) {
      await put({ id, path, body: payload, createdAt: new Date().toISOString(), attempts: 0 });
      return { queued: true };
    }
    throw e;
  }
}

let flushing = false;
export async function flushQueue(): Promise<{ sent: number; failed: number }> {
  if (flushing || !navigator.onLine) return { sent: 0, failed: 0 };
  flushing = true;
  let sent = 0;
  let failed = 0;
  try {
    for (const item of await all()) {
      try {
        await api(item.path, { method: 'POST', body: item.body });
        await remove(item.id);
        sent++;
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) break; // still offline
        // Business rejection (e.g. stale > 72h): keep for user review, record error
        failed++;
        await put({ ...item, attempts: item.attempts + 1, lastError: e instanceof Error ? e.message : 'error' });
        if (item.attempts >= 4) await remove(item.id);
      }
    }
  } finally {
    flushing = false;
  }
  return { sent, failed };
}

export function startAutoFlush() {
  window.addEventListener('online', () => void flushQueue());
  setInterval(() => void flushQueue(), 60_000);
}
