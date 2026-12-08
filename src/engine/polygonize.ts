/**
 * Polygonisation of Dijkstra output into multi-band isochrone polygons.
 *
 * There is deliberately **no convex hull** here: a hull would cut straight
 * across rivers, lakes (e.g. Lake Ohrid) and ridges. Instead:
 *
 * 1. the reached road edges are stamped onto a local metric grid with a
 *    distance-decay buffer, and each cell keeps the minimum travel time;
 * 2. marching squares extracts the level set for every requested time band
 *    from that scalar field;
 * 3. rings are Chaikin-smoothed, Douglas–Peucker-simplified and nested
 *    (outer rings vs. holes) into GeoJSON `MultiPolygon` features.
 *
 * Cells that no accessible street touches — water, cliffs, fenced blocks,
 * parks without paths — never receive a time, so contours bend around them
 * instead of bridging them.
 */

import type { DijkstraResult } from './dijkstra'
import type {
  Feature,
  FeatureCollection,
  MultiPolygon,
  Position,
} from './geojson'
import { EARTH_RADIUS_M, roundTo, type LatLon } from './geo'
import type { TravelMode } from './profiles'

export interface XY {
  x: number
  y: number
}

export const DEFAULT_BANDS_MIN: readonly number[] = [5, 10, 15, 20]

export const MIN_CELL_SIZE_M = 50
export const MAX_CELL_SIZE_M = 100

/** Hard ceiling on grid size; the cell size grows if a region needs more. */
export const MAX_GRID_CELLS = 2_500_000

/** Width of the accessible buffer around a street, per travel mode. */
const DEFAULT_BUFFER_M: Record<TravelMode, number> = {
  walk: 180,
  bike: 150,
  drive: 120,
}

/** Extra seconds added at the outer edge of the buffer (decay profile). */
const DEFAULT_DECAY_SECONDS = 25

const METERS_PER_DEGREE = (Math.PI / 180) * EARTH_RADIUS_M

export interface IsochroneBandProperties {
  minutes: number
  mode: TravelMode
  areaKm2: number
  nodeCount: number
}

export type IsochroneFeature = Feature<MultiPolygon, IsochroneBandProperties>

export interface IsochroneFeatureCollection
  extends FeatureCollection<MultiPolygon, IsochroneBandProperties> {}

export interface PolygonizeInput {
  /** Dijkstra output for one origin. */
  result: Pick<DijkstraResult, 'nodes' | 'edges' | 'maxSeconds'>
  mode: TravelMode
  /** Projection centre; defaults to the centroid of the reached nodes. */
  origin?: LatLon
  /** Time bands in minutes. Defaults to 5, 10, 15, 20. */
  bands?: readonly number[]
  /** Override the automatic 50–100 m cell size. */
  cellSizeM?: number
  /** Override the per-mode street buffer width, in metres. */
  bufferM?: number
  /** Extra travel time at the buffer edge (quadratic falloff). */
  decaySeconds?: number
  /** Chaikin smoothing passes. Default 2. */
  smoothIterations?: number
  /** Douglas–Peucker tolerance in metres. Default 0.35 × cell size. */
  simplifyToleranceM?: number
}

interface Projection {
  toMeters(lat: number, lon: number): XY
  toPosition(x: number, y: number): Position
}

interface Grid {
  times: Float64Array
  rows: number
  cols: number
  cellSize: number
  minX: number
  minY: number
  projection: Projection
}

interface RingInfo {
  points: XY[]
  area: number
  depth: number
  parent: RingInfo | null
}

// ---------------------------------------------------------------------------
// Projection & grid
// ---------------------------------------------------------------------------

function createProjection(center: LatLon): Projection {
  const metersPerDegLat = METERS_PER_DEGREE
  const metersPerDegLon =
    METERS_PER_DEGREE * Math.max(Math.cos((center.lat * Math.PI) / 180), 1e-3)

  return {
    toMeters(lat, lon) {
      return {
        x: (lon - center.lon) * metersPerDegLon,
        y: (lat - center.lat) * metersPerDegLat,
      }
    },
    toPosition(x, y) {
      return [center.lon + x / metersPerDegLon, center.lat + y / metersPerDegLat]
    },
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function centroidOf(nodes: readonly LatLon[]): LatLon {
  let lat = 0
  let lon = 0
  for (const node of nodes) {
    lat += node.lat
    lon += node.lon
  }
  return { lat: lat / nodes.length, lon: lon / nodes.length }
}

function createGrid(
  nodes: readonly LatLon[],
  projection: Projection,
  bufferM: number,
  requestedCellSize?: number,
): Grid | null {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const node of nodes) {
    const point = projection.toMeters(node.lat, node.lon)
    if (point.x < minX) minX = point.x
    if (point.x > maxX) maxX = point.x
    if (point.y < minY) minY = point.y
    if (point.y > maxY) maxY = point.y
  }

  if (!Number.isFinite(minX)) return null

  const span = Math.max(maxX - minX, maxY - minY)
  let cellSize =
    requestedCellSize ?? clamp(span / 160, MIN_CELL_SIZE_M, MAX_CELL_SIZE_M)
  if (!Number.isFinite(cellSize) || cellSize <= 0) cellSize = MIN_CELL_SIZE_M

  for (let attempt = 0; attempt < 12; attempt++) {
    const margin = bufferM + cellSize * 2
    const gridMinX = Math.floor((minX - margin) / cellSize) * cellSize
    const gridMinY = Math.floor((minY - margin) / cellSize) * cellSize
    const cols = Math.round((maxX + margin - gridMinX) / cellSize) + 1
    const rows = Math.round((maxY + margin - gridMinY) / cellSize) + 1

    if (cols * rows <= MAX_GRID_CELLS) {
      return {
        times: new Float64Array(cols * rows).fill(Number.POSITIVE_INFINITY),
        rows,
        cols,
        cellSize,
        minX: gridMinX,
        minY: gridMinY,
        projection,
      }
    }

    cellSize *= 1.4
  }

  return null
}

// ---------------------------------------------------------------------------
// Stamping: rasterise edges, keeping the minimum travel time per cell
// ---------------------------------------------------------------------------

function stampEdge(
  grid: Grid,
  a: XY,
  b: XY,
  timeA: number,
  timeB: number,
  bufferM: number,
  decaySeconds: number,
): void {
  const { times, rows, cols, cellSize, minX, minY } = grid
  if (bufferM <= 0) return

  const minCol = clamp(
    Math.floor((Math.min(a.x, b.x) - bufferM - minX) / cellSize),
    0,
    cols - 1,
  )
  const maxCol = clamp(
    Math.ceil((Math.max(a.x, b.x) + bufferM - minX) / cellSize),
    0,
    cols - 1,
  )
  const minRow = clamp(
    Math.floor((Math.min(a.y, b.y) - bufferM - minY) / cellSize),
    0,
    rows - 1,
  )
  const maxRow = clamp(
    Math.ceil((Math.max(a.y, b.y) + bufferM - minY) / cellSize),
    0,
    rows - 1,
  )

  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  const bufferSq = bufferM * bufferM

  for (let row = minRow; row <= maxRow; row++) {
    const cy = minY + (row + 0.5) * cellSize
    const rowOffset = row * cols

    for (let col = minCol; col <= maxCol; col++) {
      const cx = minX + (col + 0.5) * cellSize

      let fraction = 0
      if (lengthSq > 0) {
        fraction = ((cx - a.x) * dx + (cy - a.y) * dy) / lengthSq
        fraction = fraction < 0 ? 0 : fraction > 1 ? 1 : fraction
      }

      const nearestX = a.x + dx * fraction
      const nearestY = a.y + dy * fraction
      const offsetX = cx - nearestX
      const offsetY = cy - nearestY
      const distanceSq = offsetX * offsetX + offsetY * offsetY
      if (distanceSq > bufferSq) continue

      const distance = Math.sqrt(distanceSq)
      const ratio = distance / bufferM
      const decay = decaySeconds * ratio * ratio
      const time = timeA + (timeB - timeA) * fraction + decay

      const index = rowOffset + col
      if (time < times[index]) times[index] = time
    }
  }
}

// ---------------------------------------------------------------------------
// Marching squares
// ---------------------------------------------------------------------------

/**
 * Segment table indexed by a corner bitmask: TL=1, TR=2, BR=4, BL=8.
 * Each pair of numbers names the cell edges to connect (0 = top,
 * 1 = right, 2 = bottom, 3 = left). Ambiguous cases 5 and 10 are resolved
 * with the average of the four corners.
 */
const SEGMENT_TABLE: readonly (readonly number[])[] = [
  [],
  [3, 0],
  [0, 1],
  [3, 1],
  [1, 2],
  [],
  [0, 2],
  [3, 2],
  [2, 3],
  [0, 2],
  [],
  [1, 2],
  [3, 1],
  [0, 1],
  [3, 0],
  [],
]

function crossingFraction(a: number, b: number, level: number): number {
  if (!Number.isFinite(a)) return 1
  if (!Number.isFinite(b)) return 0
  const t = (level - a) / (b - a)
  return t < 0 ? 0 : t > 1 ? 1 : t
}

function contourPoint(
  edge: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tl: number,
  tr: number,
  br: number,
  bl: number,
  level: number,
): XY {
  switch (edge) {
    case 0:
      return { x: x0 + (x1 - x0) * crossingFraction(tl, tr, level), y: y1 }
    case 1:
      return { x: x1, y: y1 - (y1 - y0) * crossingFraction(tr, br, level) }
    case 2:
      return { x: x0 + (x1 - x0) * crossingFraction(bl, br, level), y: y0 }
    default:
      return { x: x0, y: y1 - (y1 - y0) * crossingFraction(tl, bl, level) }
  }
}

const pointKey = (point: XY) =>
  `${Math.round(point.x * 1000)}:${Math.round(point.y * 1000)}`

/** Join marching-squares segments into closed rings. */
function chainSegments(segments: Array<[XY, XY]>): XY[][] {
  const adjacency = new Map<string, number[]>()
  segments.forEach((segment, index) => {
    for (const point of segment) {
      const key = pointKey(point)
      const list = adjacency.get(key)
      if (list) list.push(index)
      else adjacency.set(key, [index])
    }
  })

  const used = new Uint8Array(segments.length)
  const rings: XY[][] = []

  for (let start = 0; start < segments.length; start++) {
    if (used[start]) continue

    const firstPoint = segments[start][0]
    const ring: XY[] = [firstPoint]
    used[start] = 1
    let current = segments[start][1]
    let closed = false

    for (let guard = 0; guard <= segments.length; guard++) {
      ring.push(current)
      if (pointKey(current) === pointKey(firstPoint)) {
        closed = true
        break
      }

      let next = -1
      for (const candidate of adjacency.get(pointKey(current)) ?? []) {
        if (!used[candidate]) {
          next = candidate
          break
        }
      }
      if (next < 0) break

      used[next] = 1
      const [a, b] = segments[next]
      current = pointKey(a) === pointKey(current) ? b : a
    }

    if (closed && ring.length >= 4) rings.push(ring)
  }

  return rings
}

function extractRings(grid: Grid, level: number): XY[][] {
  const { times, rows, cols, cellSize, minX, minY } = grid
  const segments: Array<[XY, XY]> = []

  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const tl = times[(row + 1) * cols + col]
      const tr = times[(row + 1) * cols + col + 1]
      const br = times[row * cols + col + 1]
      const bl = times[row * cols + col]

      const mask =
        (tl < level ? 1 : 0) |
        (tr < level ? 2 : 0) |
        (br < level ? 4 : 0) |
        (bl < level ? 8 : 0)
      if (mask === 0 || mask === 15) continue

      const x0 = minX + col * cellSize
      const y0 = minY + row * cellSize
      const x1 = x0 + cellSize
      const y1 = y0 + cellSize

      if (mask === 5 || mask === 10) {
        let centerInside = false
        if (
          Number.isFinite(tl) &&
          Number.isFinite(tr) &&
          Number.isFinite(br) &&
          Number.isFinite(bl)
        ) {
          centerInside = (tl + tr + br + bl) / 4 < level
        }

        const isolatedTopRight: [XY, XY] = [
          contourPoint(0, x0, y0, x1, y1, tl, tr, br, bl, level),
          contourPoint(1, x0, y0, x1, y1, tl, tr, br, bl, level),
        ]
        const isolatedBottomLeft: [XY, XY] = [
          contourPoint(2, x0, y0, x1, y1, tl, tr, br, bl, level),
          contourPoint(3, x0, y0, x1, y1, tl, tr, br, bl, level),
        ]
        const isolatedTopLeft: [XY, XY] = [
          contourPoint(3, x0, y0, x1, y1, tl, tr, br, bl, level),
          contourPoint(0, x0, y0, x1, y1, tl, tr, br, bl, level),
        ]
        const isolatedBottomRight: [XY, XY] = [
          contourPoint(1, x0, y0, x1, y1, tl, tr, br, bl, level),
          contourPoint(2, x0, y0, x1, y1, tl, tr, br, bl, level),
        ]

        // Connective case: the diagonal pair is joined, so the two *outside*
        // corners are cut off. Otherwise both inside corners are cut off.
        const diagonalIsInside =
          mask === 5 ? centerInside : centerInside
        if (mask === 5) {
          segments.push(
            ...(diagonalIsInside
              ? [isolatedTopRight, isolatedBottomLeft]
              : [isolatedTopLeft, isolatedBottomRight]),
          )
        } else {
          segments.push(
            ...(diagonalIsInside
              ? [isolatedTopLeft, isolatedBottomRight]
              : [isolatedTopRight, isolatedBottomLeft]),
          )
        }
        continue
      }

      const table = SEGMENT_TABLE[mask]
      for (let i = 0; i < table.length; i += 2) {
        segments.push([
          contourPoint(table[i], x0, y0, x1, y1, tl, tr, br, bl, level),
          contourPoint(table[i + 1], x0, y0, x1, y1, tl, tr, br, bl, level),
        ])
      }
    }
  }

  return chainSegments(segments)
}

// ---------------------------------------------------------------------------
// Ring processing
// ---------------------------------------------------------------------------

function dedupeRing(points: XY[]): XY[] {
  const out: XY[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (last && last.x === point.x && last.y === point.y) continue
    out.push(point)
  }
  if (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (first.x === last.x && first.y === last.y) out.pop()
  }
  return out
}

/** Signed area; positive means counter-clockwise in a y-north frame. */
function ringArea(points: XY[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

function pointInRing(point: XY, ring: XY[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]
    const b = ring[j]
    const intersects =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    if (intersects) inside = !inside
  }
  return inside
}

/** Chaikin corner cutting; keeps the ring closed and smooths grid staircases. */
function chaikin(points: XY[], iterations: number): XY[] {
  let ring = points
  for (let iteration = 0; iteration < iterations; iteration++) {
    if (ring.length < 3) break
    const next: XY[] = []
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 })
      next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 })
    }
    ring = next
  }
  return ring
}

function perpendicularDistanceSq(point: XY, a: XY, b: XY): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) {
    const ox = point.x - a.x
    const oy = point.y - a.y
    return ox * ox + oy * oy
  }
  let t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const px = a.x + dx * t
  const py = a.y + dy * t
  const ox = point.x - px
  const oy = point.y - py
  return ox * ox + oy * oy
}

function simplifyRing(points: XY[], toleranceM: number): XY[] {
  if (points.length <= 4 || toleranceM <= 0) return points

  const closed = [...points, points[0]]
  const keep = new Uint8Array(closed.length)
  keep[0] = 1
  keep[closed.length - 1] = 1

  const toleranceSq = toleranceM * toleranceM
  const stack: Array<[number, number]> = [[0, closed.length - 1]]

  while (stack.length > 0) {
    const [first, last] = stack.pop() as [number, number]
    let farthest = -1
    let farthestDistance = -1

    for (let i = first + 1; i < last; i++) {
      const distance = perpendicularDistanceSq(closed[i], closed[first], closed[last])
      if (distance > farthestDistance) {
        farthestDistance = distance
        farthest = i
      }
    }

    if (farthestDistance > toleranceSq && farthest > 0) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }

  const simplified = closed.filter((_, index) => keep[index] === 1)
  simplified.pop()
  return simplified
}

function orient(points: XY[], counterClockwise: boolean): XY[] {
  const isCounterClockwise = ringArea(points) > 0
  if (isCounterClockwise === counterClockwise) return points
  return [...points].reverse()
}

function toPositions(points: XY[], projection: Projection): Position[] {
  const out: Position[] = []
  for (const point of points) {
    const [lon, lat] = projection.toPosition(point.x, point.y)
    const rounded: Position = [roundTo(lon, 6), roundTo(lat, 6)]
    const last = out[out.length - 1]
    if (last && last[0] === rounded[0] && last[1] === rounded[1]) continue
    out.push(rounded)
  }
  if (out.length < 3) return []
  const first = out[0]
  const last = out[out.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]])
  return out
}

// ---------------------------------------------------------------------------
// Ring nesting → MultiPolygon
// ---------------------------------------------------------------------------

interface AssembledGeometry {
  coordinates: Position[][][]
  areaKm2: number
}

function assemblePolygons(
  rawRings: XY[][],
  grid: Grid,
  smoothIterations: number,
  simplifyToleranceM: number,
): AssembledGeometry {
  const minAreaM2 = grid.cellSize * grid.cellSize * 0.5
  const rings: RingInfo[] = []

  for (const raw of rawRings) {
    const distinct = dedupeRing(raw)
    if (distinct.length < 3) continue

    const smoothed = smoothIterations > 0 ? chaikin(distinct, smoothIterations) : distinct
    const simplified = simplifyRing(smoothed, simplifyToleranceM)
    if (simplified.length < 3) continue

    const area = ringArea(simplified)
    if (Math.abs(area) < minAreaM2) continue

    rings.push({ points: simplified, area, depth: 0, parent: null })
  }

  for (const ring of rings) {
    let depth = 0
    for (const other of rings) {
      if (other === ring) continue
      if (Math.abs(other.area) <= Math.abs(ring.area)) continue
      if (pointInRing(ring.points[0], other.points)) depth += 1
    }
    ring.depth = depth
  }

  // Holes belong to the tightest enclosing exterior ring.
  for (const ring of rings) {
    if (ring.depth % 2 === 0) continue
    let parent: RingInfo | null = null
    for (const candidate of rings) {
      if (candidate === ring || candidate.depth % 2 !== 0) continue
      if (Math.abs(candidate.area) <= Math.abs(ring.area)) continue
      if (!pointInRing(ring.points[0], candidate.points)) continue
      if (!parent || Math.abs(candidate.area) < Math.abs(parent.area)) parent = candidate
    }
    ring.parent = parent
  }

  const coordinates: Position[][][] = []
  let areaM2 = 0

  for (const ring of rings) {
    if (ring.depth % 2 !== 0) continue

    const exterior = toPositions(orient(ring.points, true), grid.projection)
    if (exterior.length < 4) continue

    const polygon: Position[][] = [exterior]
    let polygonArea = Math.abs(ring.area)

    for (const hole of rings) {
      if (hole.parent !== ring) continue
      const positions = toPositions(orient(hole.points, false), grid.projection)
      if (positions.length < 4) continue
      polygon.push(positions)
      polygonArea -= Math.abs(hole.area)
    }

    coordinates.push(polygon)
    areaM2 += Math.max(polygonArea, 0)
  }

  return {
    coordinates,
    areaKm2: Math.round((areaM2 / 1e6) * 1e4) / 1e4,
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function normalizeBands(bands: readonly number[]): number[] {
  const unique = new Set<number>()
  for (const band of bands) {
    if (!Number.isFinite(band) || band <= 0) continue
    unique.add(band)
  }
  return [...unique].sort((a, b) => a - b)
}

/**
 * Convert Dijkstra output into multi-band isochrone polygons.
 *
 * Features are ordered from the largest time band to the smallest, so a map
 * renderer that draws them in order paints the tight bands on top. That is the
 * "order cleanly" alternative to geometric band differencing: each feature is
 * the cumulative reachable area for its band.
 */
export function polygonizeIsochrone(input: PolygonizeInput): IsochroneFeatureCollection {
  const { result, mode } = input
  const empty: IsochroneFeatureCollection = { type: 'FeatureCollection', features: [] }
  if (result.nodes.length === 0 || result.edges.length === 0) return empty

  const bands = normalizeBands(input.bands ?? DEFAULT_BANDS_MIN)
  if (bands.length === 0) return empty

  const bufferM = input.bufferM ?? DEFAULT_BUFFER_M[mode] ?? 150
  const origin = input.origin ?? centroidOf(result.nodes)
  const projection = createProjection(origin)
  const grid = createGrid(result.nodes, projection, bufferM, input.cellSizeM)
  if (!grid) return empty

  const decaySeconds = input.decaySeconds ?? DEFAULT_DECAY_SECONDS

  for (const edge of result.edges) {
    const from = result.nodes[edge.from]
    const to = result.nodes[edge.to]
    if (!from || !to) continue

    stampEdge(
      grid,
      projection.toMeters(from.lat, from.lon),
      projection.toMeters(to.lat, to.lon),
      edge.arriveSec - edge.travelTimeSec,
      edge.arriveSec,
      bufferM,
      decaySeconds,
    )
  }

  const smoothIterations = Math.max(0, Math.round(input.smoothIterations ?? 2))
  const tolerance = input.simplifyToleranceM ?? grid.cellSize * 0.35
  const features: IsochroneFeature[] = []

  for (const minutes of bands) {
    const level = minutes * 60
    const rawRings = extractRings(grid, level)
    if (rawRings.length === 0) continue

    const assembled = assemblePolygons(rawRings, grid, smoothIterations, tolerance)
    if (assembled.coordinates.length === 0) continue

    let nodeCount = 0
    for (const node of result.nodes) {
      if (node.travelTimeSec <= level) nodeCount += 1
    }

    features.push({
      type: 'Feature',
      properties: { minutes, mode, areaKm2: assembled.areaKm2, nodeCount },
      geometry: { type: 'MultiPolygon', coordinates: assembled.coordinates },
    })
  }

  features.sort((a, b) => b.properties.minutes - a.properties.minutes)

  return { type: 'FeatureCollection', features }
}
