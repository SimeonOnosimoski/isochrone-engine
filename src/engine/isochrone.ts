import { dijkstra, type ReachedNode, type TraversedEdge } from './dijkstra'
import type { BBox, LatLon } from './geo'
import { buildGraph, nearestNode } from './graph'
import { loadOsmData, type FetchLike } from './overpass'
import { getProfile, type TravelMode } from './profiles'

export type ProgressStage = 'cache' | 'fetch' | 'graph' | 'search'

export interface IsochroneRequest {
  lat: number
  lon: number
  mode: TravelMode
  maxMinutes: number
}

export interface IsochroneResponse {
  request: IsochroneRequest
  mode: TravelMode
  maxMinutes: number
  maxSeconds: number
  /** Requested centre. */
  origin: LatLon
  /** Nearest routable graph node the search actually started from. */
  snapped: { id: number; lat: number; lon: number; distanceM: number }
  radiusM: number
  bbox: BBox
  cached: boolean
  source: string
  nodes: ReachedNode[]
  edges: TraversedEdge[]
  stats: {
    nodeCount: number
    edgeCount: number
    graphNodes: number
    graphEdges: number
    settled: number
    truncated: boolean
    /** Pure Dijkstra search time, excluding fetch, graph build and polygonisation. */
    searchMs: number
    durationMs: number
  }
}

export interface IsochroneDeps {
  fetchImpl?: FetchLike
  useCache?: boolean
  onProgress?: (stage: ProgressStage, message: string) => void
  /** Injectable clock, mainly for deterministic tests. */
  now?: () => number
}

/** Refuse to snap to a road further away than this; the click is probably wrong. */
export const MAX_SNAP_M = 2_000

/** Upper bound on the requested time budget (matches the 15 km radius cap). */
export const MAX_MINUTES = 120

export function normalizeRequest(request: IsochroneRequest): IsochroneRequest {
  const { lat, lon, mode } = request
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error('Latitude must be between -90 and 90')
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error('Longitude must be between -180 and 180')
  }
  if (!Number.isFinite(request.maxMinutes) || request.maxMinutes <= 0) {
    throw new Error('maxMinutes must be a positive number')
  }
  // Validates the mode too.
  getProfile(mode)

  return {
    lat,
    lon,
    mode,
    maxMinutes: Math.min(MAX_MINUTES, request.maxMinutes),
  }
}

/**
 * Full pipeline: cached OSM fetch → profile-filtered graph → snapped origin →
 * time-limited Dijkstra. Runs unchanged inside the Web Worker.
 */
export async function computeIsochrone(
  request: IsochroneRequest,
  deps: IsochroneDeps = {},
): Promise<IsochroneResponse> {
  const { onProgress, now = () => performance.now() } = deps
  const normalized = normalizeRequest(request)
  const profile = getProfile(normalized.mode)
  const startedAt = now()

  const loaded = await loadOsmData({
    lat: normalized.lat,
    lon: normalized.lon,
    mode: normalized.mode,
    maxMinutes: normalized.maxMinutes,
    fetchImpl: deps.fetchImpl,
    useCache: deps.useCache,
    onProgress: (message) => onProgress?.('fetch', message),
  })

  onProgress?.('graph', 'Building routing graph')
  const graph = buildGraph(loaded.data, profile)
  if (graph.nodeCount === 0) {
    throw new Error('No routable ways for this mode were found around this point')
  }

  onProgress?.('graph', 'Snapping origin to the road network')
  const snapped = nearestNode(graph, { lat: normalized.lat, lon: normalized.lon })
  if (!snapped) throw new Error('Could not snap the origin to the road network')
  if (snapped.distanceM > MAX_SNAP_M) {
    throw new Error(
      `Nearest routable road is ${Math.round(snapped.distanceM)} m away — move the origin closer to a road`,
    )
  }

  const maxSeconds = Math.round(normalized.maxMinutes * 60)
  onProgress?.('search', `Exploring ${graph.nodeCount.toLocaleString()} nodes`)
  const searchStartedAt = now()
  const result = dijkstra(graph, snapped.index, maxSeconds)
  const searchMs = Math.round(now() - searchStartedAt)

  return {
    request: normalized,
    mode: normalized.mode,
    maxMinutes: normalized.maxMinutes,
    maxSeconds,
    origin: { lat: normalized.lat, lon: normalized.lon },
    snapped,
    radiusM: loaded.radiusM,
    bbox: loaded.bbox,
    cached: loaded.cached,
    source: loaded.source,
    nodes: result.nodes,
    edges: result.edges,
    stats: {
      nodeCount: result.nodes.length,
      edgeCount: result.edges.length,
      graphNodes: graph.nodeCount,
      graphEdges: graph.edgeCount,
      settled: result.settled,
      truncated: result.truncated,
      searchMs,
      durationMs: Math.round(now() - startedAt),
    },
  }
}
