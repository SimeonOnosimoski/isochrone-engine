import { describe, expect, it, vi } from 'vitest'
import type { BBox } from '../geo'
import {
  buildOverpassQuery,
  fetchOsmData,
  parseOverpassPayload,
  radiusForRequest,
  splitBBox,
  type FetchLike,
} from '../overpass'
import { MAX_RADIUS_M } from '../overpass'

const bbox: BBox = { south: 41.99, west: 21.39, north: 42.01, east: 21.41 }

const payload = {
  elements: [
    { type: 'node', id: 1, lat: 41.999, lon: 21.4 },
    { type: 'node', id: 2, lat: 42.0, lon: 21.401 },
    { type: 'way', id: 100, nodes: [1, 2], tags: { highway: 'residential' } },
    { type: 'relation', id: 900, tags: { type: 'route' } },
  ],
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }) as Response

describe('radiusForRequest', () => {
  it('derives the radius from mode speed and time, capped at 15 km', () => {
    const walk = radiusForRequest('walk', 15)
    const bike = radiusForRequest('bike', 15)
    const driveShort = radiusForRequest('drive', 10)
    const driveLong = radiusForRequest('drive', 60)

    expect(walk).toBeGreaterThan(500)
    expect(walk).toBeLessThan(bike)
    expect(bike).toBeLessThan(driveShort)
    expect(driveLong).toBe(MAX_RADIUS_M)
  })

  it('rejects non-positive budgets', () => {
    expect(() => radiusForRequest('walk', 0)).toThrow()
  })
})

describe('buildOverpassQuery', () => {
  it('includes the bbox and drive highway classes only', () => {
    const query = buildOverpassQuery(bbox, 'drive')
    expect(query).toContain('41.990000,21.390000,42.010000,21.410000')
    expect(query).toContain('motorway')
    expect(query).not.toContain('footway')
    expect(query).toContain('out body;')
    expect(query).toContain('out skel qt;')
  })

  it('excludes motorways for walking and cycling', () => {
    expect(buildOverpassQuery(bbox, 'walk')).not.toMatch(/\|motorway\|/)
    expect(buildOverpassQuery(bbox, 'bike')).not.toMatch(/motorway\|/)
    expect(buildOverpassQuery(bbox, 'walk')).toContain('footway')
  })
})

describe('parseOverpassPayload', () => {
  it('extracts nodes and ways, ignoring relations', () => {
    const data = parseOverpassPayload(payload, bbox)
    expect(data.nodes).toHaveLength(2)
    expect(data.ways).toHaveLength(1)
    expect(data.ways[0].tags.highway).toBe('residential')
    expect(data.bbox).toEqual(bbox)
  })

  it('rejects malformed payloads', () => {
    expect(() => parseOverpassPayload(null, bbox)).toThrow(/unreadable/)
    expect(() => parseOverpassPayload({}, bbox)).toThrow(/elements/)
  })
})

describe('fetchOsmData mirror fallback', () => {
  const mirrors = ['https://first.example/api/interpreter', 'https://second.example/api/interpreter']

  it('falls back to the second mirror when the first fails', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) => {
      if (url.includes('first.example')) throw new Error('ECONNRESET')
      return jsonResponse(payload)
    })

    const result = await fetchOsmData({ bbox, mode: 'drive', fetchImpl, mirrors })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.mirror).toBe(mirrors[1])
    expect(result.data.nodes).toHaveLength(2)
    expect(result.data.ways).toHaveLength(1)
  })

  it('retries after an HTTP error', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('first.example')
        ? jsonResponse({}, 429)
        : jsonResponse(payload),
    )

    const result = await fetchOsmData({ bbox, mode: 'walk', fetchImpl, mirrors })
    expect(result.mirror).toBe(mirrors[1])
  })

  it('falls back when a mirror answers with an HTML error page', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('first.example')
        ? new Response('<html><body>All query workers are busy</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          })
        : jsonResponse(payload),
    )

    const result = await fetchOsmData({ bbox, mode: 'drive', fetchImpl, mirrors })
    expect(result.mirror).toBe(mirrors[1])
  })

  it('retries when Overpass returns a remark error', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('first.example')
        ? jsonResponse({ remark: 'runtime error: Query timed out', elements: [] })
        : jsonResponse(payload),
    )

    const result = await fetchOsmData({ bbox, mode: 'bike', fetchImpl, mirrors })
    expect(result.mirror).toBe(mirrors[1])
  })

  it('reports every mirror failure', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => {
      throw new Error('offline')
    })

    await expect(
      fetchOsmData({ bbox, mode: 'drive', fetchImpl, mirrors }),
    ).rejects.toThrow(/All Overpass mirrors failed/)
  })

  it('sends a POST body containing the Overpass query', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse(payload))
    await fetchOsmData({ bbox, mode: 'drive', fetchImpl, mirrors: [mirrors[0]] })

    const init = fetchImpl.mock.calls[0][1]
    expect(init?.method).toBe('POST')
    expect(init?.body).toContain('data=')
    expect(decodeURIComponent(String(init?.body))).toContain('out body;')
  })
})

describe('fetchOsmData resilience', () => {
  const mirrors = ['https://first.example/api/interpreter']
  const fullBounds = '(41.990000,21.390000,42.010000,21.410000)'

  it('retries the mirror list once before giving up', async () => {
    let calls = 0
    const fetchImpl = vi.fn<FetchLike>(async () => {
      calls += 1
      return calls === 1
        ? new Response('busy', { status: 502 })
        : jsonResponse(payload)
    })

    const result = await fetchOsmData({
      bbox,
      mode: 'walk',
      fetchImpl,
      mirrors,
      retryDelayMs: 0,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(result.data.ways).toHaveLength(1)
  })

  it('splits the bbox into tiles and merges them when the whole area fails', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
      const body = decodeURIComponent(String(init?.body ?? ''))
      return body.includes(fullBounds)
        ? new Response('busy', { status: 504 })
        : jsonResponse(payload)
    })

    const result = await fetchOsmData({
      bbox,
      mode: 'walk',
      fetchImpl,
      mirrors,
      retryDelayMs: 0,
    })

    // Two failed passes over the full bbox, then four successful tiles.
    expect(fetchImpl).toHaveBeenCalledTimes(6)
    expect(result.data.nodes.map((node) => node.id).sort()).toEqual([1, 2])
    expect(result.data.ways).toHaveLength(1)
    expect(result.data.bbox).toEqual(bbox)
  })

  it('splitBBox makes four quadrants that cover the area', () => {
    const tiles = splitBBox(bbox)
    expect(tiles).toHaveLength(4)
    expect(tiles[0]).toEqual({ south: 41.99, west: 21.39, north: 42, east: 21.4 })
    expect(tiles[3]).toEqual({ south: 42, west: 21.4, north: 42.01, east: 21.41 })
  })
})
