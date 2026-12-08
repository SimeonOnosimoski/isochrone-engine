import { describe, expect, it } from 'vitest'
import { bboxForRadius, bboxKey, haversineMeters, quantizeBBox } from '../geo'

describe('haversineMeters', () => {
  it('measures a degree of longitude at the equator', () => {
    const distance = haversineMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })
    expect(distance).toBeGreaterThan(111_000)
    expect(distance).toBeLessThan(111_400)
  })

  it('is symmetric and zero for identical points', () => {
    const a = { lat: 41.9981, lon: 21.4355 }
    const b = { lat: 44.8176, lon: 20.4633 }
    expect(haversineMeters(a, b)).toBeCloseTo(haversineMeters(b, a), 6)
    expect(haversineMeters(a, a)).toBe(0)
  })
})

describe('bboxForRadius', () => {
  it('encloses the requested radius', () => {
    const center = { lat: 41.9981, lon: 21.4355 }
    const bbox = bboxForRadius(center, 1_000)
    expect(bbox.south).toBeLessThan(center.lat)
    expect(bbox.north).toBeGreaterThan(center.lat)
    expect(bbox.west).toBeLessThan(center.lon)
    expect(bbox.east).toBeGreaterThan(center.lon)
  })

  it('clamps latitude to valid bounds', () => {
    const bbox = bboxForRadius({ lat: 89.9, lon: 0 }, 15_000)
    expect(bbox.north).toBeLessThanOrEqual(90)
    expect(bbox.south).toBeGreaterThanOrEqual(-90)
  })
})

describe('bbox quantisation for the IndexedDB cache', () => {
  it('rounds outwards to 2 decimal places', () => {
    const quantised = quantizeBBox({
      south: 41.9534,
      west: 21.3821,
      north: 42.0466,
      east: 21.4899,
    })

    expect(quantised.south).toBeCloseTo(41.95, 6)
    expect(quantised.west).toBeCloseTo(21.38, 6)
    expect(quantised.north).toBeCloseTo(42.05, 6)
    expect(quantised.east).toBeCloseTo(21.49, 6)
  })

  it('maps repeated clicks in the same cell onto one key', () => {
    // Both origins sit inside the same 0.01° cell; the outward-rounded bbox
    // therefore quantises to the same cache key.
    const first = bboxKey(quantizeBBox(bboxForRadius({ lat: 42.0, lon: 21.43 }, 400)))
    const second = bboxKey(quantizeBBox(bboxForRadius({ lat: 42.0005, lon: 21.4305 }, 400)))
    expect(first).toBe(second)
    expect(first).toMatch(/^-?\d+\.\d{2},-?\d+\.\d{2},-?\d+\.\d{2},-?\d+\.\d{2}$/)
  })

  it('keeps distinct cities on distinct keys', () => {
    const skopje = bboxKey(quantizeBBox(bboxForRadius({ lat: 41.9981, lon: 21.4355 }, 2_000)))
    const belgrade = bboxKey(quantizeBBox(bboxForRadius({ lat: 44.8176, lon: 20.4633 }, 2_000)))
    expect(skopje).not.toBe(belgrade)
  })
})
