/**
 * Speed and access profiles for the three supported travel modes.
 *
 * Speeds are tuned for Balkan / Southern-European road networks: village and
 * mountain `unclassified` / `track` roads are notably slower than their
 * Western-European counterparts, and surface penalties assume rough asphalt.
 */

export type TravelMode = 'walk' | 'bike' | 'drive'

export const TRAVEL_MODES: readonly TravelMode[] = ['walk', 'bike', 'drive']

export const MODE_LABELS: Record<TravelMode, string> = {
  walk: 'Walk',
  bike: 'Bike',
  drive: 'Drive',
}

/** The OSM tags this engine reads. Values are raw OSM strings. */
export interface WayTags {
  highway?: string
  surface?: string
  oneway?: string
  junction?: string
  access?: string
  foot?: string
  bicycle?: string
  vehicle?: string
  motor_vehicle?: string
  motorcar?: string
  maxspeed?: string
  [key: string]: string | undefined
}

export type HighwayClass =
  | 'motorway'
  | 'motorway_link'
  | 'trunk'
  | 'trunk_link'
  | 'primary'
  | 'primary_link'
  | 'secondary'
  | 'secondary_link'
  | 'tertiary'
  | 'tertiary_link'
  | 'unclassified'
  | 'residential'
  | 'service'
  | 'living_street'
  | 'track'
  | 'cycleway'
  | 'footway'
  | 'path'
  | 'steps'
  | 'pedestrian'

export type SurfaceClass = 'paved' | 'asphalt' | 'gravel' | 'unpaved' | 'dirt'

export type WayDirection = 'both' | 'forward' | 'reverse'

export interface ModeProfile {
  mode: TravelMode
  label: string
  description: string
  /** Network-average speed, used only to size the Overpass search radius. */
  averageSpeedKmh: number
  /** Free-flow speed per highway class on a paved surface. 0 = not allowed. */
  highwaySpeeds: Record<HighwayClass, number>
  /** Multipliers applied to the highway speed for a tagged surface. */
  surfaceFactors: Record<SurfaceClass, number>
  /** Penalty for classes that are implicitly rough when `surface` is absent. */
  implicitSurfaceFactors: Partial<Record<HighwayClass, number>>
  respectsOneway: boolean
  /** Cap the drive speed by the OSM `maxspeed` tag when one is present. */
  useMaxSpeedTag: boolean
}

const WALK_SPEEDS: Record<HighwayClass, number> = {
  motorway: 0,
  motorway_link: 0,
  trunk: 0,
  trunk_link: 0,
  primary: 5,
  primary_link: 5,
  secondary: 5,
  secondary_link: 5,
  tertiary: 5,
  tertiary_link: 5,
  unclassified: 4.5,
  residential: 5,
  service: 4.5,
  living_street: 5,
  track: 4.5,
  cycleway: 5,
  footway: 5,
  path: 4.5,
  steps: 2,
  pedestrian: 5,
}

const BIKE_SPEEDS: Record<HighwayClass, number> = {
  motorway: 0,
  motorway_link: 0,
  trunk: 0,
  trunk_link: 0,
  primary: 19,
  primary_link: 17,
  secondary: 19,
  secondary_link: 17,
  tertiary: 18,
  tertiary_link: 16,
  unclassified: 15,
  residential: 16,
  service: 12,
  living_street: 10,
  track: 11,
  cycleway: 19,
  footway: 6,
  path: 10,
  steps: 0,
  pedestrian: 6,
}

const DRIVE_SPEEDS: Record<HighwayClass, number> = {
  motorway: 120,
  motorway_link: 80,
  trunk: 100,
  trunk_link: 70,
  primary: 80,
  primary_link: 60,
  secondary: 70,
  secondary_link: 60,
  tertiary: 55,
  tertiary_link: 45,
  // Balkan unclassified roads are often single-lane village asphalt.
  unclassified: 40,
  residential: 30,
  service: 20,
  living_street: 15,
  track: 15,
  cycleway: 0,
  footway: 0,
  path: 0,
  steps: 0,
  pedestrian: 0,
}

export const MODE_PROFILES: Record<TravelMode, ModeProfile> = {
  walk: {
    mode: 'walk',
    label: 'Walk',
    description: 'Pedestrian, on foot',
    averageSpeedKmh: 4.8,
    highwaySpeeds: WALK_SPEEDS,
    surfaceFactors: { paved: 1, asphalt: 1, gravel: 0.95, unpaved: 0.92, dirt: 0.85 },
    implicitSurfaceFactors: { track: 0.95, path: 0.95 },
    respectsOneway: false,
    useMaxSpeedTag: false,
  },
  bike: {
    mode: 'bike',
    label: 'Bike',
    description: 'Bicycle, city / trekking',
    averageSpeedKmh: 15,
    highwaySpeeds: BIKE_SPEEDS,
    surfaceFactors: { paved: 1, asphalt: 1, gravel: 0.8, unpaved: 0.72, dirt: 0.62 },
    implicitSurfaceFactors: { track: 0.85, path: 0.9 },
    respectsOneway: true,
    useMaxSpeedTag: false,
  },
  drive: {
    mode: 'drive',
    label: 'Drive',
    description: 'Car, mixed urban and rural',
    averageSpeedKmh: 42,
    highwaySpeeds: DRIVE_SPEEDS,
    surfaceFactors: { paved: 1, asphalt: 1, gravel: 0.8, unpaved: 0.7, dirt: 0.6 },
    implicitSurfaceFactors: { track: 0.8 },
    respectsOneway: true,
    useMaxSpeedTag: true,
  },
}

export function getProfile(mode: TravelMode): ModeProfile {
  const profile = MODE_PROFILES[mode]
  if (!profile) throw new Error(`Unknown travel mode: ${String(mode)}`)
  return profile
}

/** Highway classes a profile may use (used to build the Overpass regex). */
export function allowedHighways(profile: ModeProfile): HighwayClass[] {
  return (Object.keys(profile.highwaySpeeds) as HighwayClass[]).filter(
    (highway) => profile.highwaySpeeds[highway] > 0,
  )
}

export function normalizeHighway(value: string | undefined): HighwayClass | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  return Object.hasOwn(MODE_PROFILES.walk.highwaySpeeds, normalized)
    ? (normalized as HighwayClass)
    : null
}

export function normalizeSurface(value: string | undefined): SurfaceClass | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  switch (normalized) {
    case 'paved':
    case 'asphalt':
    case 'gravel':
    case 'unpaved':
    case 'dirt':
      return normalized
    case 'compacted':
    case 'fine_gravel':
      return 'gravel'
    case 'ground':
    case 'earth':
      return 'dirt'
    default:
      return null
  }
}

const DENIED_ACCESS = new Set([
  'no',
  'private',
  'agricultural',
  'forestry',
  'military',
  'customers',
  'delivery',
  'permit',
  'restricted',
])

const ACCESS_FIELDS: Record<TravelMode, (keyof WayTags)[]> = {
  walk: ['foot', 'access'],
  bike: ['bicycle', 'vehicle', 'access'],
  drive: ['motor_vehicle', 'motorcar', 'vehicle', 'access'],
}

/**
 * Explicit access tags win over generic ones; `destination` and friends stay
 * routable, hard restrictions (`private`, `no`, …) do not.
 */
export function isAccessible(profile: ModeProfile, tags: WayTags): boolean {
  for (const field of ACCESS_FIELDS[profile.mode]) {
    const value = tags[field]?.trim().toLowerCase()
    if (!value) continue
    return !DENIED_ACCESS.has(value)
  }
  return true
}

export function parseOneway(value: string | undefined): WayDirection | null {
  if (!value) return null
  switch (value.trim().toLowerCase()) {
    case 'yes':
    case 'true':
    case '1':
      return 'forward'
    case '-1':
    case 'reverse':
      return 'reverse'
    case 'no':
    case 'false':
    case '0':
      return 'both'
    default:
      return null
  }
}

/** Direction a way may be traversed in, honouring one-way and bike exceptions. */
export function wayDirection(profile: ModeProfile, tags: WayTags): WayDirection {
  if (!profile.respectsOneway) return 'both'

  const oneway =
    parseOneway(tags.oneway) ??
    (tags.junction?.trim().toLowerCase() === 'roundabout' ? 'forward' : 'both')

  if (
    profile.mode === 'bike' &&
    oneway !== 'both' &&
    tags['oneway:bicycle']?.trim().toLowerCase() === 'no'
  ) {
    return 'both'
  }

  return oneway
}

/** Parse `maxspeed` into km/h; tolerates `50`, `50 km/h` and `30 mph`. */
export function parseMaxSpeed(value: string | undefined): number | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  if (!normalized || normalized === 'none' || normalized === 'signals') return null
  const match = normalized.match(/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?$/)
  if (!match) return null
  const amount = Number.parseFloat(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  return match[2] === 'mph' ? amount * 1.609344 : amount
}

export function surfaceFactor(
  profile: ModeProfile,
  highway: HighwayClass,
  surface: string | undefined,
): number {
  const surfaceClass = normalizeSurface(surface)
  if (surfaceClass) return profile.surfaceFactors[surfaceClass]
  return profile.implicitSurfaceFactors[highway] ?? 1
}

/**
 * Speed for a way in km/h, or `null` when the profile may not use it.
 * Kept as a pure function so it is trivially unit-testable.
 */
export function waySpeedKmh(profile: ModeProfile, tags: WayTags): number | null {
  const highway = normalizeHighway(tags.highway)
  if (!highway) return null

  const base = profile.highwaySpeeds[highway]
  if (base <= 0) return null
  if (!isAccessible(profile, tags)) return null

  let speed = base * surfaceFactor(profile, highway, tags.surface)

  if (profile.useMaxSpeedTag) {
    const limit = parseMaxSpeed(tags.maxspeed)
    if (limit !== null) speed = Math.min(speed, limit)
  }

  return Math.max(1, Math.round(speed * 10) / 10)
}
