import type { Graph } from './graph'
import { BinaryMinHeap } from './heap'

export interface ReachedNode {
  /** OSM node id. */
  id: number
  lat: number
  lon: number
  /** Exact shortest travel time from the origin, in seconds. */
  travelTimeSec: number
}

export interface TraversedEdge {
  /** Index into `DijkstraResult.nodes`. */
  from: number
  /** Index into `DijkstraResult.nodes`. */
  to: number
  /** Time spent on this segment. */
  travelTimeSec: number
  /** Arrival time at `to`, in seconds from the origin. */
  arriveSec: number
}

export interface DijkstraResult {
  originIndex: number
  maxSeconds: number
  /** True when the time limit (not the graph) cut the search short. */
  truncated: boolean
  /** Reached nodes, in order of settlement (ascending travel time). */
  nodes: ReachedNode[]
  /** Shortest-path tree segments, each tagged with its arrival time. */
  edges: TraversedEdge[]
  /** Number of nodes removed from the heap. */
  settled: number
}

/**
 * Single-source shortest-path search over the compact adjacency list.
 *
 * Edge weights are already seconds, so the cutoff `maxSeconds` is applied
 * directly: as soon as the cheapest frontier entry exceeds the budget, every
 * remaining node is unreachable within the limit and the search stops.
 * Nodes and edges that cannot be reached in time are not reported.
 */
export function dijkstra(
  graph: Graph,
  startIndex: number,
  maxSeconds: number,
): DijkstraResult {
  const { nodeCount } = graph
  if (nodeCount === 0) throw new Error('Cannot run Dijkstra on an empty graph')
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= nodeCount) {
    throw new Error(`Start node ${startIndex} is outside the graph`)
  }
  if (!(maxSeconds > 0) || !Number.isFinite(maxSeconds)) {
    throw new Error(`Time limit must be a positive number, got ${maxSeconds}`)
  }

  const dist = new Float64Array(nodeCount).fill(Number.POSITIVE_INFINITY)
  const prevNode = new Int32Array(nodeCount).fill(-1)
  const prevSeconds = new Float64Array(nodeCount)
  const settled = new Uint8Array(nodeCount)
  const heap = new BinaryMinHeap(Math.min(1024, nodeCount))

  dist[startIndex] = 0
  heap.push(startIndex, 0)

  let settledCount = 0
  let truncated = false
  /** Settlement order: monotonically non-decreasing travel time. */
  const reached: number[] = []

  while (!heap.isEmpty) {
    if (heap.peekKey() > maxSeconds) {
      truncated = true
      break
    }

    const node = heap.pop()
    const time = heap.lastKey
    if (settled[node] || time > dist[node]) continue

    settled[node] = 1
    settledCount += 1
    reached.push(node)

    const firstEdge = graph.offsets[node]
    const lastEdge = graph.offsets[node + 1]

    for (let edge = firstEdge; edge < lastEdge; edge++) {
      const next = graph.targets[edge]
      if (settled[next]) continue

      const candidate = time + graph.seconds[edge]
      // Keep over-budget relaxations in the heap: the search only stops once the
      // cheapest frontier entry exceeds the budget, which makes `truncated`
      // exact rather than a guess.
      if (candidate >= dist[next]) continue

      dist[next] = candidate
      prevNode[next] = node
      prevSeconds[next] = graph.seconds[edge]
      heap.push(next, candidate)
    }
  }

  const outputIndex = new Int32Array(nodeCount).fill(-1)
  const nodes: ReachedNode[] = reached.map((node, index) => {
    outputIndex[node] = index
    return {
      id: graph.ids[node],
      lat: graph.lat[node],
      lon: graph.lon[node],
      travelTimeSec: dist[node],
    }
  })

  const edges: TraversedEdge[] = []
  for (const node of reached) {
    const from = prevNode[node]
    if (from < 0) continue
    edges.push({
      from: outputIndex[from],
      to: outputIndex[node],
      travelTimeSec: prevSeconds[node],
      arriveSec: dist[node],
    })
  }

  return {
    originIndex: startIndex,
    maxSeconds,
    truncated,
    nodes,
    edges,
    settled: settledCount,
  }
}
