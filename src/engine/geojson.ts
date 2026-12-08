/**
 * Minimal RFC 7946 (GeoJSON) types.
 *
 * The engine deliberately avoids a GeoJSON dependency: only the geometry
 * variants this project produces are modelled, with `[lon, lat]` positions in
 * WGS84 degrees.
 */

export type Position = [number, number]

export interface Point {
  type: 'Point'
  coordinates: Position
}

export interface MultiPoint {
  type: 'MultiPoint'
  coordinates: Position[]
}

export interface LineString {
  type: 'LineString'
  coordinates: Position[]
}

export interface MultiLineString {
  type: 'MultiLineString'
  coordinates: Position[][]
}

export interface Polygon {
  type: 'Polygon'
  /** Exterior ring first, then holes. Every ring is closed. */
  coordinates: Position[][]
}

export interface MultiPolygon {
  type: 'MultiPolygon'
  coordinates: Position[][][]
}

export type Geometry =
  | Point
  | MultiPoint
  | LineString
  | MultiLineString
  | Polygon
  | MultiPolygon

export interface Feature<G extends Geometry = Geometry, P = Record<string, unknown>> {
  type: 'Feature'
  geometry: G
  properties: P
  id?: string | number
  bbox?: number[]
}

export interface FeatureCollection<
  G extends Geometry = Geometry,
  P = Record<string, unknown>,
> {
  type: 'FeatureCollection'
  features: Feature<G, P>[]
  bbox?: number[]
}
