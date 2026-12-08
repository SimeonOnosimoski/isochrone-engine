import { describe, expect, it } from 'vitest'
import {
  allowedHighways,
  getProfile,
  isAccessible,
  parseMaxSpeed,
  wayDirection,
  waySpeedKmh,
} from '../profiles'

const walk = getProfile('walk')
const bike = getProfile('bike')
const drive = getProfile('drive')

describe('travel mode access rules', () => {
  it('excludes motorway and trunk from walking and cycling', () => {
    expect(waySpeedKmh(walk, { highway: 'motorway' })).toBeNull()
    expect(waySpeedKmh(walk, { highway: 'trunk' })).toBeNull()
    expect(waySpeedKmh(bike, { highway: 'motorway' })).toBeNull()
    expect(waySpeedKmh(bike, { highway: 'trunk' })).toBeNull()
    expect(allowedHighways(walk)).not.toContain('motorway')
    expect(allowedHighways(bike)).not.toContain('trunk')
  })

  it('excludes footways, paths and steps from driving', () => {
    expect(waySpeedKmh(drive, { highway: 'footway' })).toBeNull()
    expect(waySpeedKmh(drive, { highway: 'path' })).toBeNull()
    expect(waySpeedKmh(drive, { highway: 'steps' })).toBeNull()
    expect(waySpeedKmh(drive, { highway: 'cycleway' })).toBeNull()
  })

  it('honours explicit access restrictions', () => {
    expect(waySpeedKmh(walk, { highway: 'residential', foot: 'no' })).toBeNull()
    expect(waySpeedKmh(bike, { highway: 'cycleway', bicycle: 'no' })).toBeNull()
    expect(waySpeedKmh(drive, { highway: 'residential', access: 'private' })).toBeNull()
    expect(waySpeedKmh(drive, { highway: 'residential', access: 'destination' })).toBe(30)
    expect(isAccessible(walk, { highway: 'footway' })).toBe(true)
  })

  it('ignores unknown highway classes', () => {
    expect(waySpeedKmh(walk, { highway: 'construction' })).toBeNull()
    expect(waySpeedKmh(drive, {})).toBeNull()
  })
})

describe('speed model', () => {
  it('uses Balkan-tuned default speeds', () => {
    expect(waySpeedKmh(drive, { highway: 'motorway' })).toBe(120)
    expect(waySpeedKmh(drive, { highway: 'primary' })).toBe(80)
    expect(waySpeedKmh(drive, { highway: 'unclassified' })).toBe(40)
    expect(waySpeedKmh(drive, { highway: 'track' })).toBeLessThan(
      waySpeedKmh(drive, { highway: 'unclassified' }) ?? 0,
    )
    expect(waySpeedKmh(walk, { highway: 'residential' })).toBe(5)
    expect(waySpeedKmh(walk, { highway: 'steps' })).toBe(2)
  })

  it('applies surface penalties', () => {
    expect(waySpeedKmh(drive, { highway: 'residential', surface: 'gravel' })).toBe(24)
    expect(waySpeedKmh(drive, { highway: 'residential', surface: 'dirt' })).toBe(18)
    expect(waySpeedKmh(bike, { highway: 'track', surface: 'gravel' })).toBeCloseTo(8.8, 5)
    expect(waySpeedKmh(walk, { highway: 'path', surface: 'dirt' })).toBeCloseTo(3.8, 5)
  })

  it('penalises untagged track surfaces implicitly', () => {
    const untagged = waySpeedKmh(drive, { highway: 'track' }) ?? 0
    expect(untagged).toBeLessThan(waySpeedKmh(drive, { highway: 'track', surface: 'paved' }) ?? 0)
  })

  it('caps drive speeds by the maxspeed tag', () => {
    expect(waySpeedKmh(drive, { highway: 'primary', maxspeed: '50' })).toBe(50)
    expect(waySpeedKmh(drive, { highway: 'motorway', maxspeed: '30 mph' })).toBeCloseTo(48.3, 1)
    expect(parseMaxSpeed('none')).toBeNull()
    expect(parseMaxSpeed('signals')).toBeNull()
  })
})

describe('one-way handling', () => {
  it('lets pedestrians walk against one-way streets', () => {
    expect(wayDirection(walk, { highway: 'residential', oneway: 'yes' })).toBe('both')
    expect(wayDirection(walk, { highway: 'residential', oneway: '-1' })).toBe('both')
  })

  it('respects one-way for cars and bikes', () => {
    expect(wayDirection(drive, { highway: 'residential', oneway: 'yes' })).toBe('forward')
    expect(wayDirection(drive, { highway: 'residential', oneway: '-1' })).toBe('reverse')
    expect(wayDirection(bike, { highway: 'residential', oneway: 'yes' })).toBe('forward')
    expect(wayDirection(bike, { highway: 'residential', oneway: 'no' })).toBe('both')
  })

  it('honours contraflow cycling exceptions', () => {
    expect(
      wayDirection(bike, {
        highway: 'residential',
        oneway: 'yes',
        'oneway:bicycle': 'no',
      }),
    ).toBe('both')
    // Cars ignore the bicycle exception.
    expect(
      wayDirection(drive, {
        highway: 'residential',
        oneway: 'yes',
        'oneway:bicycle': 'no',
      }),
    ).toBe('forward')
  })

  it('treats roundabouts as one-way for vehicles', () => {
    expect(wayDirection(drive, { highway: 'primary', junction: 'roundabout' })).toBe('forward')
    expect(wayDirection(walk, { highway: 'primary', junction: 'roundabout' })).toBe('both')
  })
})
