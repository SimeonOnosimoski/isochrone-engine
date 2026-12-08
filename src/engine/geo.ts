/** Small geodesy helpers shared by the engine. Pure functions only. */

export interface LatLon {
  lat: number
  lon: number
}

export interface BBox {
  south: number
  west: number
  north: number
  east: number
}

/** Mean Earth radius (IUGG), in metres. */
export const EARTH_RADIUS_M = 6_371_008.8

/** Cache-snapping precision for bounding boxes (2 decimal places ≈ 1.1 km). */
export const BBOX_DECIMALS = 2

const toRad = (degrees: number) => (degrees * Math.PI) / 180

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

/** Great-circle distance between two WGS84 points, in metres. */
export function haversineMeters(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Axis-aligned box that encloses every point within `radiusM` of `center`.
 * Good enough for city-scale radii; no pole special-casing beyond clamping.
 */
export function bboxForRadius(center: LatLon, radiusM: number): BBox {
  const dLat = (radiusM / EARTH_RADIUS_M) * (180 / Math.PI)
  const cosLat = Math.max(Math.cos(toRad(center.lat)), 1e-6)
  const dLon = dLat / cosLat
  return {
    south: clamp(center.lat - dLat, -90, 90),
    west: clamp(center.lon - dLon, -180, 180),
    north: clamp(center.lat + dLat, -90, 90),
    east: clamp(center.lon + dLon, -180, 180),
  }
}

/**
 * Snap a bbox to a fixed grid, rounding *outwards* so a cached query always
 * covers the area that was requested (never clips the reachable network).
 */
export function quantizeBBox(bbox: BBox, decimals = BBOX_DECIMALS): BBox {
  const factor = 10 ** decimals
  const floor = (value: number) => Math.floor(value * factor) / factor
  const ceil = (value: number) => Math.ceil(value * factor) / factor
  return {
    south: clamp(floor(bbox.south), -90, 90),
    west: clamp(floor(bbox.west), -180, 180),
    north: clamp(ceil(bbox.north), -90, 90),
    east: clamp(ceil(bbox.east), -180, 180),
  }
}

/** Stable cache key for a quantised bbox, e.g. `41.95,21.39,42.05,21.48`. */
export function bboxKey(bbox: BBox, decimals = BBOX_DECIMALS): string {
  return [bbox.south, bbox.west, bbox.north, bbox.east]
    .map((value) => value.toFixed(decimals))
    .join(',')
}

export function bboxCenter(bbox: BBox): LatLon {
  return {
    lat: (bbox.south + bbox.north) / 2,
    lon: (bbox.west + bbox.east) / 2,
  }
}

/** Round to a fixed number of decimals (shared by GeoJSON writers). */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}
