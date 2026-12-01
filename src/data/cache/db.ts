import { openDB, type IDBPDatabase } from 'idb';

const DB_NAME = 'japan-drive-sim-cache-v1';
const DB_VERSION = 1;

interface CacheEntry<T = unknown> {
  key: string;
  value: T;
  ts: number;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('mvt')) {
          db.createObjectStore('mvt', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('dem')) {
          db.createObjectStore('dem', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export async function cacheGet<T>(
  store: 'mvt' | 'dem' | 'meta',
  key: string,
  maxAgeMs = 1000 * 60 * 60 * 24 * 7,
): Promise<T | null> {
  try {
    const db = await getDb();
    const entry = (await db.get(store, key)) as CacheEntry<T> | undefined;
    if (!entry) return null;
    if (Date.now() - entry.ts > maxAgeMs) {
      db.delete(store, key).catch(() => {});
      return null;
    }
    return entry.value;
  } catch {
    return null;
  }
}

export async function cacheSet<T>(
  store: 'mvt' | 'dem' | 'meta',
  key: string,
  value: T,
): Promise<void> {
  try {
    const db = await getDb();
    await db.put(store, { key, value, ts: Date.now() } satisfies CacheEntry<T>);
  } catch {
    // Quota exceeded or private browsing — ignore silently
  }
}
