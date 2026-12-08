import type { OsmData } from './graph'

const DB_NAME = 'isochrone-engine'
const DB_VERSION = 1
const STORE = 'osm-bbox-cache'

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
        resolve(entry?.data ?? null)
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
      const entry: CachedBBox = { key, data, storedAt: Date.now() }
      tx.objectStore(STORE).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {
    // A full or blocked IndexedDB must never break routing.
  }
}

/** Number of cached bboxes (handy for the UI / diagnostics). */
export async function cachedBBoxCount(): Promise<number> {
  const db = await openDb()
  if (!db) return 0

  try {
    return await new Promise<number>((resolve) => {
      const tx = db.transaction(STORE, 'readonly')
      const request = tx.objectStore(STORE).count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(0)
    })
  } catch {
    return 0
  }
}
