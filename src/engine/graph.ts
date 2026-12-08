import { haversineMeters, type LatLon } from './geo'
import { wayDirection, waySpeedKmh, type ModeProfile, type WayTags } from './profiles'

export interface OsmNode {
  id: number
  lat: number
  lon: number
}

export interface OsmWay {
  id: number
  tags: WayTags
  nodes: number[]
}

/** Raw, mode-agnostic OSM extract for one bounding box. */
export interface OsmData {
  nodes: OsmNode[]
  ways: OsmWay[]
  bbox: { south: number; west: number; north: number; east: number }
}

/**
 * Compact adjacency list in CSR form:
 * neighbours of node `u` are `targets[offsets[u] … offsets[u + 1]]`, and the
 * traversal cost of each directed edge is `seconds[i]`.
 */
export interface Graph {
  /** OSM node id per graph index. */
  ids: Float64Array
  lat: Float64Array
  lon: Float64Array
  /** Length `nodeCount + 1`. */
  offsets: Int32Array
  targets: Int32Array
  /** Travel time in seconds for each directed edge. */
  seconds: Float64Array
  nodeCount: number
  edgeCount: number
}

export interface DirectedEdgeInput {
  from: number
  to: number
  seconds: number
}

/**
 * Build a CSR graph from already-indexed nodes and directed, weighted edges.
 * Used by `buildGraph` and directly by the synthetic-grid unit tests.
 */
export function createGraph(nodes: LatLon[], edges: DirectedEdgeInput[]): Graph {
  const nodeCount = nodes.length
  const ids = new Float64Array(nodeCount)
  const lat = new Float64Array(nodeCount)
  const lon = new Float64Array(nodeCount)
  const degree = new Int32Array(nodeCount)

  for (let i = 0; i < nodeCount; i++) {
    ids[i] = i
    lat[i] = nodes[i].lat
    lon[i] = nodes[i].lon
  }

  for (const edge of edges) {
    if (!isValidEdge(edge, nodeCount)) continue
    degree[edge.from] += 1
  }

  const offsets = new Int32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i++) offsets[i + 1] = offsets[i] + degree[i]

  const targets = new Int32Array(edges.length)
  const seconds = new Float64Array(edges.length)
  const cursor = offsets.slice(0, nodeCount)

  let used = 0
  for (const edge of edges) {
    if (!isValidEdge(edge, nodeCount)) continue
    const slot = cursor[edge.from]++
    targets[slot] = edge.to
    seconds[slot] = edge.seconds
    used += 1
  }

  return {
    ids,
    lat,
    lon,
    offsets,
    targets,
    seconds,
    nodeCount,
    edgeCount: used,
  }
}

function isValidEdge(edge: DirectedEdgeInput, nodeCount: number): boolean {
  return (
    Number.isInteger(edge.from) &&
    Number.isInteger(edge.to) &&
    edge.from >= 0 &&
    edge.to >= 0 &&
    edge.from < nodeCount &&
    edge.to < nodeCount &&
    Number.isFinite(edge.seconds) &&
    edge.seconds > 0
  )
}

/**
 * Turn raw OSM ways into a directed, time-weighted graph for a single profile.
 * Edges are weighted with `haversine distance / speed`, i.e. seconds of travel.
 */
export function buildGraph(data: OsmData, profile: ModeProfile): Graph {
  const coordsById = new Map<number, OsmNode>()
  for (const node of data.nodes) coordsById.set(node.id, node)

  const indexById = new Map<number, number>()
  const ids: number[] = []
  const lats: number[] = []
  const lons: number[] = []
  const degree: number[] = []
  const edges: DirectedEdgeInput[] = []

  const indexFor = (node: OsmNode): number => {
    const existing = indexById.get(node.id)
    if (existing !== undefined) return existing
    const index = ids.length
    indexById.set(node.id, index)
    ids.push(node.id)
    lats.push(node.lat)
    lons.push(node.lon)
    degree.push(0)
    return index
  }

  for (const way of data.ways) {
    const speedKmh = waySpeedKmh(profile, way.tags)
    if (speedKmh === null) continue

    const direction = wayDirection(profile, way.tags)
    const metersPerSecond = speedKmh / 3.6

    for (let i = 0; i + 1 < way.nodes.length; i++) {
      const a = coordsById.get(way.nodes[i])
      const b = coordsById.get(way.nodes[i + 1])
      if (!a || !b || a.id === b.id) continue

      const seconds = haversineMeters(a, b) / metersPerSecond
      if (!Number.isFinite(seconds) || seconds <= 0) continue

      const aIndex = indexFor(a)
      const bIndex = indexFor(b)

      if (direction !== 'reverse') {
        edges.push({ from: aIndex, to: bIndex, seconds })
        degree[aIndex] += 1
      }
      if (direction !== 'forward') {
        edges.push({ from: bIndex, to: aIndex, seconds })
        degree[bIndex] += 1
      }
    }
  }

  const nodeCount = ids.length
  const offsets = new Int32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i++) offsets[i + 1] = offsets[i] + degree[i]

  const targets = new Int32Array(edges.length)
  const seconds = new Float64Array(edges.length)
  const cursor = offsets.slice(0, nodeCount)

  for (const edge of edges) {
    const slot = cursor[edge.from]++
    targets[slot] = edge.to
    seconds[slot] = edge.seconds
  }

  return {
    ids: Float64Array.from(ids),
    lat: Float64Array.from(lats),
    lon: Float64Array.from(lons),
    offsets,
    targets,
    seconds,
    nodeCount,
    edgeCount: edges.length,
  }
}

export interface SnapResult {
  index: number
  id: number
  lat: number
  lon: number
  distanceM: number
}

/** Nearest graph node to a coordinate, by great-circle distance. */
export function nearestNode(graph: Graph, point: LatLon): SnapResult | null {
  if (graph.nodeCount === 0) return null

  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  const target: LatLon = { lat: point.lat, lon: point.lon }

  for (let i = 0; i < graph.nodeCount; i++) {
    const distance = haversineMeters(target, { lat: graph.lat[i], lon: graph.lon[i] })
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }

  if (best < 0) return null

  return {
    index: best,
    id: graph.ids[best],
    lat: graph.lat[best],
    lon: graph.lon[best],
    distanceM: bestDistance,
  }
}
