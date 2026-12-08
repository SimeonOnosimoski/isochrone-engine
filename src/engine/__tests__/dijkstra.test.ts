import { describe, expect, it } from 'vitest'
import { dijkstra } from '../dijkstra'
import type { LatLon } from '../geo'
import { createGraph } from '../graph'

/**
 * Synthetic square grid: unit spacing, uniform edge weight, bidirectional
 * edges. Node `r * cols + c` sits at grid position (r, c).
 */
function grid(rows: number, cols: number, seconds: number) {
  const nodes: LatLon[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) nodes.push({ lat: row, lon: col })
  }

  const at = (row: number, col: number) => row * cols + col
  const edges = []

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (col + 1 < cols) {
        edges.push(
          { from: at(row, col), to: at(row, col + 1), seconds },
          { from: at(row, col + 1), to: at(row, col), seconds },
        )
      }
      if (row + 1 < rows) {
        edges.push(
          { from: at(row, col), to: at(row + 1, col), seconds },
          { from: at(row + 1, col), to: at(row, col), seconds },
        )
      }
    }
  }

  return { graph: createGraph(nodes, edges), at }
}

describe('dijkstra on a synthetic grid', () => {
  it('returns exact shortest travel times from a corner', () => {
    const { graph, at } = grid(5, 5, 60)
    const result = dijkstra(graph, at(0, 0), 10_000)

    expect(result.nodes).toHaveLength(25)
    expect(result.truncated).toBe(false)
    expect(result.nodes[0].travelTimeSec).toBe(0)

    const byId = new Map(result.nodes.map((node) => [node.id, node]))
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        const node = byId.get(at(row, col))
        expect(node).toBeDefined()
        // Manhattan distance × edge weight, no diagonal shortcuts.
        expect(node?.travelTimeSec).toBeCloseTo((row + col) * 60, 6)
      }
    }
  })

  it('returns reached nodes in ascending travel time', () => {
    const { graph } = grid(6, 6, 15)
    const times = dijkstra(graph, 0, 10_000).nodes.map((node) => node.travelTimeSec)
    const sorted = [...times].sort((a, b) => a - b)
    expect(times).toEqual(sorted)
  })

  it('terminates once the time budget is exceeded', () => {
    const { graph, at } = grid(5, 5, 60)
    const result = dijkstra(graph, at(0, 0), 120)

    // Only nodes with row + col <= 2 fit in 120 s.
    expect(result.nodes).toHaveLength(6)
    expect(result.truncated).toBe(true)
    for (const node of result.nodes) {
      expect(node.travelTimeSec).toBeLessThanOrEqual(120)
    }
  })

  it('emits the shortest-path tree with arrival times on every edge', () => {
    const { graph, at } = grid(4, 4, 30)
    const result = dijkstra(graph, at(1, 1), 10_000)

    expect(result.edges).toHaveLength(result.nodes.length - 1)

    for (const edge of result.edges) {
      const from = result.nodes[edge.from]
      const to = result.nodes[edge.to]
      expect(edge.arriveSec).toBeCloseTo(to.travelTimeSec, 6)
      expect(from.travelTimeSec + edge.travelTimeSec).toBeCloseTo(edge.arriveSec, 6)
      expect(edge.travelTimeSec).toBeCloseTo(30, 6)
    }
  })

  it('prefers a cheaper detour over a direct expensive edge', () => {
    const graph = createGraph(
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 0, lon: 2 },
      ],
      [
        { from: 0, to: 1, seconds: 100 },
        { from: 0, to: 2, seconds: 10 },
        { from: 2, to: 1, seconds: 10 },
      ],
    )

    const result = dijkstra(graph, 0, 10_000)
    const target = result.nodes.find((node) => node.id === 1)
    expect(target?.travelTimeSec).toBeCloseTo(20, 6)
  })

  it('respects one-way edges', () => {
    const graph = createGraph(
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
      ],
      [{ from: 0, to: 1, seconds: 12 }],
    )

    const forward = dijkstra(graph, 0, 10_000)
    expect(forward.nodes.map((node) => node.id)).toEqual([0, 1])
    expect(forward.edges).toHaveLength(1)

    const backward = dijkstra(graph, 1, 10_000)
    expect(backward.nodes.map((node) => node.id)).toEqual([1])
    expect(backward.edges).toHaveLength(0)
  })

  it('omits unreachable components', () => {
    const graph = createGraph(
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 5, lon: 5 },
      ],
      [{ from: 0, to: 1, seconds: 10 }],
    )

    const result = dijkstra(graph, 0, 10_000)
    expect(result.nodes).toHaveLength(2)
    expect(result.nodes.some((node) => node.id === 2)).toBe(false)
  })

  it('rejects invalid start nodes and time limits', () => {
    const { graph } = grid(3, 3, 10)
    expect(() => dijkstra(graph, -1, 60)).toThrow(/outside the graph/)
    expect(() => dijkstra(graph, 99, 60)).toThrow(/outside the graph/)
    expect(() => dijkstra(graph, 0, 0)).toThrow(/positive/)
    expect(() => dijkstra(createGraph([], []), 0, 60)).toThrow(/empty graph/)
  })
})
