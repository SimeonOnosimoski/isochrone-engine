/**
 * RFC 7946 export helpers for the two result layers:
 * the isochrone contour polygons and the traversed road network.
 */

import type { DijkstraResult } from './dijkstra'
import { roundTo } from './geo'
import type {
  Feature,
  FeatureCollection,
  LineString,
  MultiPolygon,
} from './geojson'
import type { IsochroneFeatureCollection } from './polygonize'
import type { TravelMode } from './profiles'

export const GEOJSON_MIME_TYPE = 'application/geo+json'
export const GEOJSON_EXTENSION = '.geojson'

export interface RoadSegmentProperties {
  mode: TravelMode
  fromId: number
  toId: number
  travelTimeSec: number
  arriveSec: number
}

export type RoadNetworkFeatureCollection = FeatureCollection<
  LineString,
  RoadSegmentProperties
>

/** Normalised copy of the contour collection, safe to hand to a file writer. */
export function isochroneContoursToGeoJSON(
  collection: IsochroneFeatureCollection,
): IsochroneFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: collection.features.map((feature) => ({
      type: 'Feature',
      properties: {
        minutes: feature.properties.minutes,
        mode: feature.properties.mode,
        areaKm2: feature.properties.areaKm2,
        nodeCount: feature.properties.nodeCount,
      },
      geometry: {
        type: 'MultiPolygon',
        coordinates: feature.geometry.coordinates.map((polygon) =>
          polygon.map((ring) => ring.map(([lon, lat]) => [lon, lat])),
        ),
      },
    })),
  }
}

/**
 * Every traversed (shortest-path tree) segment as a `LineString`, annotated with
 * the arrival time at its head node.
 */
export function traversedRoadNetworkToGeoJSON(
  result: Pick<DijkstraResult, 'nodes' | 'edges'>,
  mode: TravelMode,
): RoadNetworkFeatureCollection {
  const features: Feature<LineString, RoadSegmentProperties>[] = []

  for (const edge of result.edges) {
    const from = result.nodes[edge.from]
    const to = result.nodes[edge.to]
    if (!from || !to) continue

    const coordinates: LineString['coordinates'] = [
      [roundTo(from.lon, 6), roundTo(from.lat, 6)],
      [roundTo(to.lon, 6), roundTo(to.lat, 6)],
    ]

    features.push({
      type: 'Feature',
      properties: {
        mode,
        fromId: from.id,
        toId: to.id,
        travelTimeSec: roundTo(edge.travelTimeSec, 1),
        arriveSec: roundTo(edge.arriveSec, 1),
      },
      geometry: { type: 'LineString', coordinates },
    })
  }

  return { type: 'FeatureCollection', features }
}

export type GeoJSONExportValue =
  | string
  | FeatureCollection<MultiPolygon | LineString, unknown>
  | Feature<MultiPolygon | LineString, unknown>

/** Serialise to a GeoJSON string; strings pass through unchanged. */
export function serializeGeoJSON(value: GeoJSONExportValue, space = 0): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, space)
}

function ensureGeoJSONFileName(fileName: string): string {
  return fileName.toLowerCase().endsWith(GEOJSON_EXTENSION)
    ? fileName
    : `${fileName}${GEOJSON_EXTENSION}`
}

/**
 * Trigger a browser download of a `.geojson` file. Uses an object URL and a
 * temporary anchor, so it works from both the main thread and a worker's
 * owning document.
 */
export function downloadGeoJSON(
  value: GeoJSONExportValue,
  fileName = 'isochrones.geojson',
  space = 0,
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('downloadGeoJSON requires a browser document')
  }

  const blob = new Blob([serializeGeoJSON(value, space)], {
    type: GEOJSON_MIME_TYPE,
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = ensureGeoJSONFileName(fileName)
  anchor.rel = 'noopener'
  anchor.style.display = 'none'

  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

/**
 * Copy a GeoJSON document to the clipboard, falling back to the legacy
 * `execCommand('copy')` path on non-secure origins.
 */
export async function copyGeoJSONToClipboard(
  value: GeoJSONExportValue,
  space = 0,
): Promise<void> {
  const text = serializeGeoJSON(value, space)
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined

  if (clipboard && typeof clipboard.writeText === 'function') {
    await clipboard.writeText(text)
    return
  }

  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-1000px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    textarea.remove()
    if (copied) return
  }

  throw new Error('Clipboard is not available in this environment')
}
