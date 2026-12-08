/**
 * Isochrone polygonisation tests.
 *
 * Fixtures are Dijkstra-shaped objects built by hand, so the tests exercise the
 * grid, marching squares and ring nesting without touching the network.
 */

import { describe, expect, it } from 'vitest'
import type { DijkstraResult } from '../dijkstra'
import { polygonizeIsochrone } from '../polygonize'

const LAT0 = 42
const LON0 = 21.4
const METERS_PER_DEG_LAT = 111_194.9
const COS_LAT = Math.cos((LAT0 * Math.PI) / 180)

interface FixtureNode {
  lat: number
  lon: number
  time: number
}

interface FixtureEdge {
  from: number
  to: number
  tFrom: number
  tTo: number
}

function makeResult(nodes: FixtureNode[], edges: FixtureEdge[]): DijkstraResult {
  return {
    originIndex: 0,
    maxSeconds: Math.max(...nodes.map((node) => node.time), 0),
    truncated: false,
    nodes: nodes.map((node, index) => ({
      id: index + 1,
      lat: node.lat,
      lon: node.lon,
      travelTimeSec: node.time,
    })),
    edges: edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      travelTimeSec: Math.abs(edge.tTo - edge.tFrom),
      arriveSec: edge.tTo,
    })),
    settled: nodes.length,
  }
}

function twoWay(edges: FixtureEdge[]): FixtureEdge[] {
  return edges.flatMap((edge) => [
    edge,
    { from: edge.to, to: edge.from, tFrom: edge.tTo, tTo: edge.tFrom },
  ])
}

/** A straight street heading east, ~149 m per hop at walking pace. */
function straightStreet(count = 12) {
  const nodes = Array.from({ length: count }, (_, index) => ({
    lat: LAT0,
    lon: LON0 + index * 0.0018,
    time: index * 95,
  }))
  const edges = twoWay(
    nodes.slice(0, -1).map((_, index) => ({
      from: index,
      to: index + 1,
      tFrom: index * 95,
      tTo: (index + 1) * 95,
    })),
  )
  return makeResult(nodes, edges)
}

describe('polygonizeIsochrone', () => {
  it('produces ordered multi-band MultiPolygon features with properties', () => {
    const result = straightStreet()
    const collection = polygonizeIsochrone({
      result,
      mode: 'walk',
      bands: [5, 10],
      origin: { lat: LAT0, lon: LON0 + 0.01 },
    })

    expect(collection.type).toBe('FeatureCollection')
    // Largest band first, so renderers can paint tight bands on top.
    expect(collection.features.map((feature) => feature.properties.minutes)).toEqual([10, 5])

    const [ten, five] = collection.features
    expect(five.properties).toMatchObject({ minutes: 5, mode: 'walk' })
    expect(five.properties.areaKm2).toBeGreaterThan(0)
    expect(ten.properties.areaKm2).toBeGreaterThan(five.properties.areaKm2)
    // Cumulative node counts (times are 95 s apart).
    expect(five.properties.nodeCount).toBe(4) // 0, 95, 190, 285
    expect(ten.properties.nodeCount).toBe(7) // + 380, 475, 570

    for (const feature of collection.features) {
      expect(feature.geometry.type).toBe('MultiPolygon')
      for (const polygon of feature.geometry.coordinates) {
        for (const ring of polygon) {
          expect(ring.length).toBeGreaterThanOrEqual(4)
          expect(ring[0]).toEqual(ring[ring.length - 1])
          for (const [lon, lat] of ring) {
            expect(Number.isFinite(lon)).toBe(true)
            expect(Number.isFinite(lat)).toBe(true)
            expect(Math.abs(lon - LON0)).toBeLessThan(0.05)
            expect(Math.abs(lat - LAT0)).toBeLessThan(0.05)
          }
        }
      }
    }
  })

  it('keeps the outer ring counter-clockwise and holes clockwise', () => {
    const result = straightStreet()
    const feature = polygonizeIsochrone({ result, mode: 'walk', bands: [10] }).features[0]

    const signedArea = (ring: number[][]) => {
      let sum = 0
      for (let i = 0; i < ring.length - 1; i++) {
        sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
      }
      return sum / 2
    }

    for (const polygon of feature.geometry.coordinates) {
      expect(signedArea(polygon[0])).toBeGreaterThan(0)
      for (const hole of polygon.slice(1)) {
        expect(signedArea(hole)).toBeLessThan(0)
      }
    }
  })

  it('bends around an enclosed block instead of filling it (hole, not hull)', () => {
    const sideLat = 400 / METERS_PER_DEG_LAT
    const sideLon = sideLat / COS_LAT

    const nodes: FixtureNode[] = [
      { lat: LAT0, lon: LON0, time: 0 },
      { lat: LAT0, lon: LON0 + sideLon, time: 100 },
      { lat: LAT0 + sideLat, lon: LON0 + sideLon, time: 200 },
      { lat: LAT0 + sideLat, lon: LON0, time: 300 },
    ]
    const edges = twoWay([
      { from: 0, to: 1, tFrom: 0, tTo: 100 },
      { from: 1, to: 2, tFrom: 100, tTo: 200 },
      { from: 2, to: 3, tFrom: 200, tTo: 300 },
      { from: 3, to: 0, tFrom: 300, tTo: 400 },
    ])

    const collection = polygonizeIsochrone({
      result: makeResult(nodes, edges),
      mode: 'walk',
      bands: [10],
      bufferM: 100,
      cellSizeM: 50,
    })

    expect(collection.features).toHaveLength(1)
    const geometry = collection.features[0].geometry
    expect(geometry.coordinates).toHaveLength(1)
    // The inaccessible interior becomes a hole in the outer ring.
    expect(geometry.coordinates[0].length).toBe(2)
  })

  it('returns one polygon per disconnected road cluster', () => {
    const first = straightStreet(4)
    const secondStreet = straightStreet(4)

    const nodes = [
      ...first.nodes.map((node) => ({ lat: node.lat, lon: node.lon, time: node.travelTimeSec })),
      ...secondStreet.nodes.map((node) => ({
        lat: node.lat + 0.05,
        lon: node.lon,
        time: node.travelTimeSec,
      })),
    ]
    const offset = first.nodes.length
    const edges = [
      ...first.edges.map((edge) => ({
        from: edge.from,
        to: edge.to,
        tFrom: edge.arriveSec - edge.travelTimeSec,
        tTo: edge.arriveSec,
      })),
      ...secondStreet.edges.map((edge) => ({
        from: edge.from + offset,
        to: edge.to + offset,
        tFrom: edge.arriveSec - edge.travelTimeSec,
        tTo: edge.arriveSec,
      })),
    ]

    const collection = polygonizeIsochrone({
      result: makeResult(nodes, edges),
      mode: 'walk',
      bands: [10],
      bufferM: 100,
    })

    expect(collection.features[0].geometry.coordinates).toHaveLength(2)
  })

  it('stays far smaller than the convex hull of an L-shaped route', () => {
    const eastSpacing = 0.0026
    const northSpacing = 0.0019
    const nodes: FixtureNode[] = []
    const edges: FixtureEdge[] = []

    for (let i = 0; i < 10; i++) {
      nodes.push({ lat: LAT0, lon: LON0 + i * eastSpacing, time: i * 150 })
    }
    for (let i = 1; i < 10; i++) {
      nodes.push({
        lat: LAT0 + i * northSpacing,
        lon: LON0 + 9 * eastSpacing,
        time: (9 + i) * 150,
      })
    }
    for (let i = 0; i < nodes.length - 1; i++) {
      edges.push({ from: i, to: i + 1, tFrom: nodes[i].time, tTo: nodes[i + 1].time })
    }

    const collection = polygonizeIsochrone({
      result: makeResult(nodes, twoWay(edges)),
      mode: 'walk',
      bands: [60],
      bufferM: 120,
    })

    const feature = collection.features[0]
    const spanX = 9 * eastSpacing * METERS_PER_DEG_LAT * COS_LAT
    const spanY = 9 * northSpacing * METERS_PER_DEG_LAT
    const boundingBoxKm2 = (spanX * spanY) / 1e6

    // A convex hull would cover most of the bounding box; the corridor does not.
    expect(feature.properties.areaKm2).toBeLessThan(boundingBoxKm2 * 0.6)
    expect(feature.geometry.coordinates.length).toBe(1)
  })

  it('returns an empty collection for an empty search', () => {
    const collection = polygonizeIsochrone({
      result: { nodes: [], edges: [], maxSeconds: 600 },
      mode: 'walk',
    })
    expect(collection).toEqual({ type: 'FeatureCollection', features: [] })
  })
})
