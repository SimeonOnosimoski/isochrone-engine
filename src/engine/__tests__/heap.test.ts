import { describe, expect, it } from 'vitest'
import { BinaryMinHeap } from '../heap'

describe('BinaryMinHeap', () => {
  it('pops keys in ascending order', () => {
    const heap = new BinaryMinHeap(4)
    const entries: [number, number][] = [
      [10, 50],
      [11, 10],
      [12, 90],
      [13, 30],
      [14, 70],
    ]
    for (const [node, key] of entries) heap.push(node, key)

    const popped: [number, number][] = []
    while (!heap.isEmpty) {
      const node = heap.pop()
      popped.push([node, heap.lastKey])
    }

    expect(popped).toEqual([
      [11, 10],
      [13, 30],
      [10, 50],
      [14, 70],
      [12, 90],
    ])
  })

  it('keeps ordering across internal growth', () => {
    const heap = new BinaryMinHeap(2)
    const keys = Array.from({ length: 2_000 }, (_, i) => ((i * 7919) % 5_003) + 1)
    keys.forEach((key, node) => heap.push(node, key))

    let previous = Number.NEGATIVE_INFINITY
    for (let i = 0; i < keys.length; i++) {
      heap.pop()
      expect(heap.lastKey).toBeGreaterThanOrEqual(previous)
      previous = heap.lastKey
    }
    expect(heap.isEmpty).toBe(true)
  })

  it('reports an empty heap safely', () => {
    const heap = new BinaryMinHeap()
    expect(heap.pop()).toBe(-1)
    expect(heap.peekNode()).toBe(-1)
    expect(heap.peekKey()).toBe(Number.POSITIVE_INFINITY)
    expect(heap.size).toBe(0)
  })
})
