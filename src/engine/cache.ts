import type { OsmData } from './graph'

const DB_NAME = 'isochrone-engine'
const DB_VERSION = 1
const STORE = 'osm-bbox-cache'

/**
 * Extracts are evicted after this long. OSM edits are slow enough that a week of
 * staleness is invisible in practice, and without a cap the store grows by one
 * full extract per mode/bbox cell until the origin quota is exhausted.
 */
const TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface CachedBBox {
  key: string
  data: OsmData
  storedAt: number
}

let dbPromise: Promise<IDBDatabase | null> | null = null

/** IndexedDB is unavailable in Node (unit tests) and in some private modes. */
export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null)
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(null)
      return
    }

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })

  return dbPromise
}

/** Read a cached extract for a quantised bbox key. Never throws. */
export async function readCachedBBox(key: string): Promise<OsmData | null> {
  const db = await openDb()
  if (!db) return null

  try {
    return await new Promise<OsmData | null>((resolve) => {
      const tx = db.transaction(STORE, 'readonly')
      const request = tx.objectStore(STORE).get(key)
      request.onsuccess = () => {
        const entry = request.result as CachedBBox | undefined
        if (!entry) {
          resolve(null)
          return
        }
        if (Date.now() - entry.storedAt > TTL_MS) {
          resolve(null)
          return
        }
        resolve(entry.data)
      }
      request.onerror = () => resolve(null)
      tx.onabort = () => resolve(null)
    })
  } catch {
    return null
  }
}

/** Persist an extract under its quantised bbox key. Never throws. */
export async function writeCachedBBox(key: string, data: OsmData): Promise<void> {
  const db = await openDb()
  if (!db) return

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      const entry: CachedBBox = { key, data, storedAt: Date.now() }
      store.put(entry)

      const cutoff = Date.now() - TTL_MS
      const cursorRequest = store.openCursor()
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result
        if (!cursor) return
        if ((cursor.value as CachedBBox).storedAt < cutoff) cursor.delete()
        cursor.continue()
      }

      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {
    // A full or blocked IndexedDB must never break routing.
  }
}
