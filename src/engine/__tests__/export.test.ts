import { describe, expect, it } from 'vitest'
import type { DijkstraResult } from '../dijkstra'
import {
  copyGeoJSONToClipboard,
  downloadGeoJSON,
  isochroneContoursToGeoJSON,
  serializeGeoJSON,
  traversedRoadNetworkToGeoJSON,
} from '../export'
import type { IsochroneFeatureCollection } from '../polygonize'

const result: Pick<DijkstraResult, 'nodes' | 'edges'> = {
  nodes: [
    { id: 101, lat: 41.9981, lon: 21.4355, travelTimeSec: 0 },
    { id: 102, lat: 41.9991, lon: 21.4355, travelTimeSec: 24.2 },
  ],
  edges: [{ from: 0, to: 1, travelTimeSec: 24.24, arriveSec: 24.24 }],
}

const contours: IsochroneFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { minutes: 10, mode: 'walk', areaKm2: 1.2345, nodeCount: 120 },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [21.43, 41.99],
              [21.44, 41.99],
              [21.44, 42.0],
              [21.43, 41.99],
            ],
          ],
        ],
      },
    },
  ],
}

describe('traversedRoadNetworkToGeoJSON', () => {
  it('emits one LineString per traversed segment with arrival times', () => {
    const network = traversedRoadNetworkToGeoJSON(result, 'walk')

    expect(network.type).toBe('FeatureCollection')
    expect(network.features).toHaveLength(1)
    expect(network.features[0]).toMatchObject({
      type: 'Feature',
      properties: {
        mode: 'walk',
        fromId: 101,
        toId: 102,
        travelTimeSec: 24.2,
        arriveSec: 24.2,
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [21.4355, 41.9981],
          [21.4355, 41.9991],
        ],
      },
    })
  })

  it('skips edges referring to missing nodes', () => {
    const network = traversedRoadNetworkToGeoJSON(
      { nodes: result.nodes.slice(0, 1), edges: result.edges },
      'bike',
    )
    expect(network.features).toHaveLength(0)
  })
})

describe('serializeGeoJSON', () => {
  it('produces valid RFC 7946 JSON without legacy crs members', () => {
    const text = serializeGeoJSON(traversedRoadNetworkToGeoJSON(result, 'drive'), 2)
    const parsed = JSON.parse(text)

    expect(parsed.type).toBe('FeatureCollection')
    expect(parsed.features[0].type).toBe('Feature')
    expect(parsed.features[0].geometry.type).toBe('LineString')
    expect(parsed.crs).toBeUndefined()
    expect(text).toContain('\n  "')
  })

  it('passes strings through unchanged', () => {
    expect(serializeGeoJSON('{"type":"FeatureCollection","features":[]}')).toBe(
      '{"type":"FeatureCollection","features":[]}',
    )
  })
})

describe('isochroneContoursToGeoJSON', () => {
  it('normalises contour features and keeps their properties', () => {
    const exported = isochroneContoursToGeoJSON(contours)

    expect(exported.type).toBe('FeatureCollection')
    expect(exported.features[0].geometry.type).toBe('MultiPolygon')
    expect(exported.features[0].properties).toEqual({
      minutes: 10,
      mode: 'walk',
      areaKm2: 1.2345,
      nodeCount: 120,
    })
    expect(JSON.parse(serializeGeoJSON(exported)).features[0].geometry.coordinates).toEqual(
      contours.features[0].geometry.coordinates,
    )
  })
})

describe('browser-only helpers', () => {
  it('refuses to download without a DOM instead of throwing a native error', () => {
    expect(() => downloadGeoJSON(contours)).toThrow(/browser document/)
  })

  it('rejects the clipboard promise when no clipboard is available', async () => {
    await expect(copyGeoJSONToClipboard(contours)).rejects.toThrow(/Clipboard/)
  })
})
