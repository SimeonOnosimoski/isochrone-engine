import { readCachedBBox, writeCachedBBox } from './cache'
import {
  bboxForRadius,
  bboxKey,
  quantizeBBox,
  type BBox,
} from './geo'
import type { OsmData, OsmNode, OsmWay } from './graph'
import {
  allowedHighways,
  getProfile,
  type TravelMode,
  type WayTags,
} from './profiles'

/** Hard cap on the search radius, as required by the product spec. */
export const MAX_RADIUS_M = 15_000

export const MIN_RADIUS_M = 300

/**
 * Public Overpass instances, tried in order. The main FOSSGIS instance is
 * frequently at capacity (502) and the VK Maps mirror is the most reliable
 * fallback; private.coffee/kumi currently answers with a broken-database page.
 */
export const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
] as const

/** Extra head-room so an isochrone never clips at the bbox edge. */
const RADIUS_BUFFER = 1.2

const DEFAULT_TIMEOUT_MS = 45_000

/** Pause before a second pass over the mirror list. */
const RETRY_DELAY_MS = 1_200

/** Fallback tiling: four quadrants are small enough for the overloaded mirrors. */
const TILE_ROWS = 2
const TILE_COLS = 2

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface OverpassParseResult {
  data: OsmData
}

interface OverpassElement {
  type?: string
  id?: number
  lat?: number
  lon?: number
  nodes?: number[]
  tags?: Record<string, string>
}

interface OverpassPayload {
  elements?: OverpassElement[]
  remark?: string
}

/**
 * Radius in metres for a mode/time budget: network average speed × time,
 * plus a safety buffer, clamped to the 15 km Overpass cap.
 */
export function radiusForRequest(mode: TravelMode, maxMinutes: number): number {
  if (!(maxMinutes > 0)) throw new Error('maxMinutes must be positive')
  const profile = getProfile(mode)
  const metres = profile.averageSpeedKmh * (maxMinutes / 60) * 1000
  return Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, Math.round(metres * RADIUS_BUFFER)))
}

/** Overpass QL for every routable way in a bbox, plus the nodes they reference. */
export function buildOverpassQuery(bbox: BBox, mode: TravelMode): string {
  const profile = getProfile(mode)
  const highways = allowedHighways(profile).sort().join('|')
  const bounds = [bbox.south, bbox.west, bbox.north, bbox.east]
    .map((value) => value.toFixed(6))
    .join(',')

  return [
    '[out:json][timeout:90];',
    '(',
    `  way["highway"~"^(${highways})$"]["area"!="yes"](${bounds});`,
    ');',
    'out body;',
    '>;',
    'out skel qt;',
  ].join('\n')
}

export function parseOverpassPayload(payload: unknown, bbox: BBox): OsmData {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Overpass returned an unreadable payload')
  }

  const { elements } = payload as OverpassPayload
  if (!Array.isArray(elements)) {
    throw new Error('Overpass payload is missing an `elements` array')
  }

  const nodes: OsmNode[] = []
  const ways: OsmWay[] = []

  for (const element of elements) {
    if (!element || typeof element !== 'object') continue

    if (element.type === 'node') {
      if (
        typeof element.id !== 'number' ||
        typeof element.lat !== 'number' ||
        typeof element.lon !== 'number'
      ) {
        continue
      }
      nodes.push({ id: element.id, lat: element.lat, lon: element.lon })
    } else if (element.type === 'way') {
      if (typeof element.id !== 'number' || !Array.isArray(element.nodes)) continue
      if (element.nodes.length < 2) continue
      ways.push({
        id: element.id,
        tags: (element.tags ?? {}) as WayTags,
        nodes: element.nodes.filter((id) => typeof id === 'number'),
      })
    }
  }

  return { nodes, ways, bbox }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface FetchOsmOptions {
  bbox: BBox
  mode: TravelMode
  fetchImpl?: FetchLike
  mirrors?: readonly string[]
  timeoutMs?: number
  /** Pause before a second pass over the mirror list (0 in tests). */
  retryDelayMs?: number
  onAttempt?: (mirror: string, attempt: number) => void
  onProgress?: (message: string) => void
}

export interface OsmFetchResult {
  data: OsmData
  /** Mirror that answered. */
  mirror: string
}

/** Split a bbox into rows × cols sub-boxes for the tiled fallback. */
export function splitBBox(bbox: BBox, rows = TILE_ROWS, cols = TILE_COLS): BBox[] {
  const tiles: BBox[] = []
  const latStep = (bbox.north - bbox.south) / rows
  const lonStep = (bbox.east - bbox.west) / cols

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      tiles.push({
        south: bbox.south + row * latStep,
        north: bbox.south + (row + 1) * latStep,
        west: bbox.west + col * lonStep,
        east: bbox.west + (col + 1) * lonStep,
      })
    }
  }

  return tiles
}

/** Merge tile extracts, de-duplicating ways/nodes that straddle a tile edge. */
export function mergeOsmData(tiles: readonly OsmData[], bbox: BBox): OsmData {
  const nodes = new Map<number, OsmNode>()
  const ways = new Map<number, OsmWay>()

  for (const tile of tiles) {
    for (const node of tile.nodes) nodes.set(node.id, node)
    for (const way of tile.ways) ways.set(way.id, way)
  }

  return { nodes: [...nodes.values()], ways: [...ways.values()], bbox }
}

/** One Overpass request with its own timeout and payload validation. */
async function requestMirror(
  mirror: string,
  query: string,
  bbox: BBox,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<OsmData> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(mirror, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'isochrone-engine/0.1 (isochrone demo)',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
    }

    const contentType = response.headers.get('content-type') ?? ''
    const text = await response.text()

    let payload: OverpassPayload
    try {
      payload = JSON.parse(text) as OverpassPayload
    } catch {
      // Busy mirrors answer with an HTML/plain-text error page (e.g. "all query
      // workers are busy"), which must not look like a JSON bug.
      const snippet = text
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140)
      throw new Error(
        `mirror returned ${contentType || 'a non-JSON response'}` +
          (snippet ? `: ${snippet}` : ''),
      )
    }
    if (typeof payload.remark === 'string' && /error|timed? ?out|out of memory/i.test(payload.remark)) {
      throw new Error(`Overpass remark: ${payload.remark}`)
    }

    const data = parseOverpassPayload(payload, bbox)
    if (data.ways.length === 0 && data.nodes.length === 0) {
      throw new Error('Overpass returned no routable ways for this area')
    }

    return data
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Query Overpass for a bbox. Strategy, in order:
 * 1. every mirror once,
 * 2. every mirror again after a short pause (502/504 are often transient),
 * 3. split the bbox into four quadrants and merge the extracts.
 */
export async function fetchOsmData(options: FetchOsmOptions): Promise<OsmFetchResult> {
  const {
    bbox,
    mode,
    fetchImpl = fetch,
    mirrors = OVERPASS_MIRRORS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retryDelayMs = RETRY_DELAY_MS,
    onAttempt,
    onProgress,
  } = options

  if (mirrors.length === 0) throw new Error('No Overpass mirrors configured')

  const failures: string[] = []

  const attemptArea = async (
    target: BBox,
    notifyAttempts: boolean,
  ): Promise<OsmFetchResult | null> => {
    const query = buildOverpassQuery(target, mode)

    for (let attempt = 0; attempt < mirrors.length; attempt++) {
      const mirror = mirrors[attempt]
      if (notifyAttempts) onAttempt?.(mirror, attempt)

      try {
        const data = await requestMirror(mirror, query, target, fetchImpl, timeoutMs)
        return { data, mirror }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        failures.push(`${mirror.replace('https://', '')}: ${reason}`)
      }
    }

    return null
  }

  const first = await attemptArea(bbox, true)
  if (first) return first

  onProgress?.('Mirrors busy — retrying in a moment')
  if (retryDelayMs > 0) await sleep(retryDelayMs)

  const second = await attemptArea(bbox, true)
  if (second) return second

  onProgress?.(`Splitting the area into ${TILE_ROWS * TILE_COLS} tiles`)

  const tiles = splitBBox(bbox)
  const parts: OsmData[] = []
  let answeredBy = ''

  for (let index = 0; index < tiles.length; index++) {
    onProgress?.(`Fetching tile ${index + 1}/${tiles.length}`)
    const part = await attemptArea(tiles[index], false)
    if (!part) {
      throw new Error(`All Overpass mirrors failed — ${summarizeFailures(failures)}`)
    }
    parts.push(part.data)
    answeredBy = part.mirror
  }

  return { data: mergeOsmData(parts, bbox), mirror: answeredBy }
}

/** One line per mirror, using its most recent failure. */
function summarizeFailures(failures: readonly string[]): string {
  const byMirror = new Map<string, string>()

  for (const failure of failures) {
    const separator = failure.indexOf(': ')
    if (separator === -1) continue
    byMirror.set(failure.slice(0, separator), failure.slice(separator + 2))
  }

  return [...byMirror].map(([mirror, reason]) => `${mirror}: ${reason}`).join('; ')
}

export interface LoadOsmOptions {
  lat: number
  lon: number
  mode: TravelMode
  maxMinutes: number
  fetchImpl?: FetchLike
  useCache?: boolean
  onProgress?: (message: string) => void
}

export interface LoadOsmResult {
  data: OsmData
  /** Quantised bbox, i.e. the cache key space. */
  bbox: BBox
  radiusM: number
  cached: boolean
  source: string
}

/**
 * Resolve the OSM extract for a request:
 * 1. derive and quantise the bbox (2 decimal places),
 * 2. serve from IndexedDB when the same mode/cell was fetched before,
 * 3. otherwise hit Overpass (with mirror fallback) and store the result.
 */
export async function loadOsmData(options: LoadOsmOptions): Promise<LoadOsmResult> {
  const { lat, lon, mode, maxMinutes, fetchImpl, useCache = true, onProgress } = options

  if (!(maxMinutes > 0)) throw new Error('maxMinutes must be positive')
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new Error('lat out of range')
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new Error('lon out of range')

  const radiusM = radiusForRequest(mode, maxMinutes)
  const bbox = quantizeBBox(bboxForRadius({ lat, lon }, radiusM))
  // Overpass queries filter by mode-specific highway classes, so cache keys include the mode.
  const key = `${mode}:${bboxKey(bbox)}`

  onProgress?.('Checking IndexedDB cache')
  if (useCache) {
    const cached = await readCachedBBox(key)
    if (cached && cached.ways.length > 0) {
      return { data: cached, bbox, radiusM, cached: true, source: 'IndexedDB cache' }
    }
  }

  onProgress?.('Querying Overpass')
  const { data, mirror } = await fetchOsmData({
    bbox,
    mode,
    fetchImpl,
    onProgress: (message) => onProgress?.(message),
  })

  if (useCache) {
    await writeCachedBBox(key, data)
  }

  return {
    data,
    bbox,
    radiusM,
    cached: false,
    source: mirror.replace('https://', '').replace('/api/interpreter', ''),
  }
}
