/**
 * Binary min-heap over (node index, key) pairs, backed by typed arrays.
 *
 * Dijkstra uses lazy deletion instead of `decreaseKey`: stale entries are
 * pushed again with a smaller key and ignored when popped. `lastKey` exposes
 * the key of the entry returned by the most recent `pop()`.
 */
export class BinaryMinHeap {
  private nodes: Int32Array
  private keys: Float64Array
  private count = 0

  /** Key belonging to the node returned by the last `pop()`. */
  lastKey = 0

  constructor(capacity = 1024) {
    const initial = Math.max(1, capacity)
    this.nodes = new Int32Array(initial)
    this.keys = new Float64Array(initial)
  }

  get size(): number {
    return this.count
  }

  get isEmpty(): boolean {
    return this.count === 0
  }

  peekNode(): number {
    return this.count === 0 ? -1 : this.nodes[0]
  }

  peekKey(): number {
    return this.count === 0 ? Number.POSITIVE_INFINITY : this.keys[0]
  }

  push(node: number, key: number): void {
    if (this.count === this.nodes.length) this.grow()

    let index = this.count++
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (this.keys[parent] <= key) break
      this.nodes[index] = this.nodes[parent]
      this.keys[index] = this.keys[parent]
      index = parent
    }
    this.nodes[index] = node
    this.keys[index] = key
  }

  /** Remove and return the node with the smallest key, or -1 when empty. */
  pop(): number {
    if (this.count === 0) return -1

    const topNode = this.nodes[0]
    this.lastKey = this.keys[0]

    const lastNode = this.nodes[--this.count]
    const lastKey = this.keys[this.count]

    if (this.count > 0) {
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        if (left >= this.count) break
        const right = left + 1
        const child =
          right < this.count && this.keys[right] < this.keys[left] ? right : left
        if (this.keys[child] >= lastKey) break
        this.nodes[index] = this.nodes[child]
        this.keys[index] = this.keys[child]
        index = child
      }
      this.nodes[index] = lastNode
      this.keys[index] = lastKey
    }

    return topNode
  }

  private grow(): void {
    const capacity = this.nodes.length * 2
    const nodes = new Int32Array(capacity)
    nodes.set(this.nodes)
    const keys = new Float64Array(capacity)
    keys.set(this.keys)
    this.nodes = nodes
    this.keys = keys
  }
}
