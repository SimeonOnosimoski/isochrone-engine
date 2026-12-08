import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type MapMouseEvent,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useEffect, useRef } from 'react'
import type { RoadNetworkFeatureCollection } from '../engine/export'
import type { IsochroneFeatureCollection } from '../engine/polygonize'
import { CARTO_DARK_STYLE, DEFAULT_ORIGIN, DEFAULT_ZOOM } from '../mapConfig'

export interface MapFocus {
  lat: number
  lon: number
  zoom: number
  nonce: number
}

interface IsochroneMapProps {
  origin: { lat: number; lon: number }
  bands: IsochroneFeatureCollection | null
  roads: RoadNetworkFeatureCollection | null
  colors: Record<number, string>
  showXRay: boolean
  xrayMaxSeconds: number
  focus: MapFocus | null
  onPick: (lat: number, lon: number) => void
}

interface MapState {
  bands: IsochroneFeatureCollection | null
  roads: RoadNetworkFeatureCollection | null
  colors: Record<number, string>
  showXRay: boolean
  xrayMaxSeconds: number
}

type SourceData = Parameters<GeoJSONSource['setData']>[0]

const EMPTY_COLLECTION: SourceData = { type: 'FeatureCollection', features: [] }

function bandColorExpression(
  colors: Record<number, string>,
): ExpressionSpecification | string {
  const entries = Object.entries(colors)
  if (entries.length === 0) return '#34d399'

  const expression: unknown[] = ['match', ['get', 'minutes']]
  for (const [minutes, color] of entries) expression.push(Number(minutes), color)
  expression.push('#a1a1aa')
  return expression as ExpressionSpecification
}

function xrayColorExpression(maxSeconds: number): ExpressionSpecification {
  const max = Math.max(1, maxSeconds)
  return [
    'interpolate',
    ['linear'],
    ['get', 'arriveSec'],
    0,
    '#67e8f9',
    max * 0.5,
    '#fbbf24',
    max,
    '#fb7185',
  ] as ExpressionSpecification
}

function applyMapState(map: MapLibreMap, state: MapState): void {
  const isochroneSource = map.getSource('isochrones') as GeoJSONSource | undefined
  isochroneSource?.setData(state.bands ?? EMPTY_COLLECTION)

  const roadSource = map.getSource('roads') as GeoJSONSource | undefined
  roadSource?.setData(state.roads ?? EMPTY_COLLECTION)

  const color = bandColorExpression(state.colors)
  map.setPaintProperty('isochrone-fill', 'fill-color', color)
  map.setPaintProperty('isochrone-fill', 'fill-opacity', 0.35)
  map.setPaintProperty('isochrone-line', 'line-color', color)
  map.setPaintProperty('isochrone-line', 'line-width', 2)

  map.setLayoutProperty('road-xray', 'visibility', state.showXRay ? 'visible' : 'none')
  map.setPaintProperty(
    'road-xray',
    'line-color',
    xrayColorExpression(state.xrayMaxSeconds),
  )
}

export function IsochroneMap({
  origin,
  bands,
  roads,
  colors,
  showXRay,
  xrayMaxSeconds,
  focus,
  onPick,
}: IsochroneMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const markerRef = useRef<Marker | null>(null)
  const loadedRef = useRef(false)

  const pickRef = useRef(onPick)
  const stateRef = useRef<MapState>({ bands, roads, colors, showXRay, xrayMaxSeconds })

  // Refs are synced in effects, never during render: the map event handlers and
  // the load callback read them after commit.
  useEffect(() => {
    pickRef.current = onPick
  }, [onPick])

  useEffect(() => {
    stateRef.current = { bands, roads, colors, showXRay, xrayMaxSeconds }
  }, [bands, roads, colors, showXRay, xrayMaxSeconds])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const map = new MapLibreMap({
      container,
      style: CARTO_DARK_STYLE,
      center: [DEFAULT_ORIGIN.lon, DEFAULT_ORIGIN.lat],
      zoom: DEFAULT_ZOOM,
      attributionControl: { compact: true },
    })

    mapRef.current = map
    // On narrow screens the control panel is a bottom sheet, so the map
    // controls move to the free top-left corner.
    const controlCorner = window.matchMedia('(max-width: 767px)').matches
      ? 'top-left'
      : 'bottom-right'
    map.addControl(new NavigationControl({ showCompass: false }), controlCorner)
    map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 110 }), controlCorner)

    const marker = new Marker({
      color: '#34d399',
      draggable: true,
    })
      .setLngLat([DEFAULT_ORIGIN.lon, DEFAULT_ORIGIN.lat])
      .addTo(map)

    marker.on('dragend', () => {
      const position = marker.getLngLat()
      pickRef.current(position.lat, position.lng)
    })

    markerRef.current = marker

    map.on('click', (event: MapMouseEvent) => {
      pickRef.current(event.lngLat.lat, event.lngLat.lng)
    })

    map.on('load', () => {
      map.addSource('isochrones', { type: 'geojson', data: EMPTY_COLLECTION })
      map.addLayer({
        id: 'isochrone-fill',
        type: 'fill',
        source: 'isochrones',
        paint: {
          'fill-color': '#34d399',
          'fill-opacity': 0.35,
        },
      })
      map.addLayer({
        id: 'isochrone-line',
        type: 'line',
        source: 'isochrones',
        paint: {
          'line-color': '#34d399',
          'line-width': 2,
          'line-opacity': 0.95,
        },
      })

      map.addSource('roads', { type: 'geojson', data: EMPTY_COLLECTION })
      map.addLayer({
        id: 'road-xray',
        type: 'line',
        source: 'roads',
        layout: { visibility: 'none' },
        paint: {
          'line-color': '#67e8f9',
          'line-width': 1.4,
          'line-opacity': 0.9,
        },
      })

      map.getCanvas().style.cursor = 'crosshair'
      loadedRef.current = true
      applyMapState(map, stateRef.current)
    })

    return () => {
      loadedRef.current = false
      marker.remove()
      markerRef.current = null
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    markerRef.current?.setLngLat([origin.lon, origin.lat])
  }, [origin.lat, origin.lon])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    applyMapState(map, stateRef.current)
  }, [bands, roads, colors, showXRay, xrayMaxSeconds])

  useEffect(() => {
    if (!focus) return
    mapRef.current?.flyTo({
      center: [focus.lon, focus.lat],
      zoom: focus.zoom,
      duration: 900,
    })
    // Only re-fly on a new jump target, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce])

  return <div ref={containerRef} className="absolute inset-0 h-full w-full" />
}
