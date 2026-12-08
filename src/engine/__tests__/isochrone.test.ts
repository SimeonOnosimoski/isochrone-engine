import { describe, expect, it } from 'vitest'
import { computeIsochrone, normalizeRequest } from '../isochrone'
import type { FetchLike } from '../overpass'

/** A three-node residential street running north from (42, 21.4). */
const street = {
  elements: [
    { type: 'node', id: 1, lat: 42.0, lon: 21.4 },
    { type: 'node', id: 2, lat: 42.001, lon: 21.4 },
    { type: 'node', id: 3, lat: 42.002, lon: 21.4 },
    { type: 'way', id: 10, nodes: [1, 2, 3], tags: { highway: 'residential' } },
  ],
}

const respondWith = (body: unknown): FetchLike => async () =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

describe('computeIsochrone', () => {
  it('snaps the origin and returns exact arrival times', async () => {
    const result = await computeIsochrone(
      { lat: 42.0, lon: 21.4, mode: 'drive', maxMinutes: 10 },
      { fetchImpl: respondWith(street), useCache: false },
    )

    expect(result.mode).toBe('drive')
    expect(result.maxSeconds).toBe(600)
    expect(result.snapped.distanceM).toBeLessThan(1)
    expect(result.nodes).toHaveLength(3)
    expect(result.nodes[0].travelTimeSec).toBe(0)

    // ~111 m per hop at 30 km/h ≈ 13.35 s per segment.
    expect(result.nodes[1].travelTimeSec).toBeCloseTo(13.35, 1)
    expect(result.nodes[2].travelTimeSec).toBeCloseTo(26.7, 1)
    expect(result.edges).toHaveLength(2)
    for (const edge of result.edges) {
      expect(edge.arriveSec).toBeLessThanOrEqual(result.maxSeconds)
    }

    expect(result.stats.graphNodes).toBe(3)
    expect(result.stats.truncated).toBe(false)
    expect(result.cached).toBe(false)
  })

  it('withholds nodes beyond the time budget', async () => {
    const result = await computeIsochrone(
      { lat: 42.0, lon: 21.4, mode: 'bike', maxMinutes: 0.15 },
      { fetchImpl: respondWith(street), useCache: false },
    )

    // 9 s at 16 km/h is under one 25 s segment.
    expect(result.nodes).toHaveLength(1)
    expect(result.stats.truncated).toBe(true)
  })

  it('reports an empty graph when the mode may not use the area', async () => {
    const motorway = {
      elements: [
        { type: 'node', id: 1, lat: 42.0, lon: 21.4 },
        { type: 'node', id: 2, lat: 42.001, lon: 21.4 },
        { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'motorway' } },
      ],
    }

    await expect(
      computeIsochrone(
        { lat: 42.0, lon: 21.4, mode: 'walk', maxMinutes: 15 },
        { fetchImpl: respondWith(motorway), useCache: false },
      ),
    ).rejects.toThrow(/No routable ways/)
  })

  it('reports a helpful error when the click is far from any road', async () => {
    await expect(
      computeIsochrone(
        { lat: 42.5, lon: 21.4, mode: 'walk', maxMinutes: 15 },
        { fetchImpl: respondWith(street), useCache: false },
      ),
    ).rejects.toThrow(/away/)
  })
})

describe('normalizeRequest', () => {
  it('clamps absurd time budgets and validates input', () => {
    expect(normalizeRequest({ lat: 42, lon: 21, mode: 'walk', maxMinutes: 999 }).maxMinutes).toBe(120)
    expect(() => normalizeRequest({ lat: 100, lon: 21, mode: 'walk', maxMinutes: 10 })).toThrow(/Latitude/)
    expect(() => normalizeRequest({ lat: 42, lon: 21, mode: 'walk', maxMinutes: 0 })).toThrow(/positive/)
    expect(() =>
      normalizeRequest({ lat: 42, lon: 21, mode: 'fly' as never, maxMinutes: 10 }),
    ).toThrow(/Unknown travel mode/)
  })
})
