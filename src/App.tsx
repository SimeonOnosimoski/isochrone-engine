import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IsochroneMap, type MapFocus } from './components/IsochroneMap'
import { DEFAULT_ORIGIN } from './mapConfig'
import { LocationSearch, type SearchResult } from './components/LocationSearch'
import {
  downloadGeoJSON,
  isochroneContoursToGeoJSON,
  traversedRoadNetworkToGeoJSON,
} from './engine/export'
import { MODE_LABELS, TRAVEL_MODES, type TravelMode } from './engine/profiles'
import { useIsochrone } from './hooks/useIsochrone'

const MACEDONIA_PRESETS = [
  { name: 'Skopje (Centar)', lat: DEFAULT_ORIGIN.lat, lon: DEFAULT_ORIGIN.lon },
  { name: 'Ohrid (Old Town)', lat: 41.1172, lon: 20.8016 },
  { name: 'Bitola (Širok Sokak)', lat: 41.0297, lon: 21.3292 },
  { name: 'Gostivar', lat: 41.796, lon: 20.9082 },
  { name: 'Tetovo', lat: 42.0069, lon: 20.9715 },
  { name: 'Štip', lat: 41.7458, lon: 22.1958 },
  { name: 'Mavrovo', lat: 41.6586, lon: 20.7336 },
]

const BAND_PRESETS = [
  { id: 'short', label: '5 / 10 / 15 min', bands: [5, 10, 15] },
  { id: 'long', label: '10 / 20 / 30 min', bands: [10, 20, 30] },
]

/** Emerald → teal → amber → coral. */
const COLOR_RAMP = ['#34d399', '#2dd4bf', '#fbbf24', '#fb7185']

const numberFormat = new Intl.NumberFormat('en-US')

function buildColorMap(bands: number[]): Record<number, string> {
  const sorted = [...bands].sort((a, b) => a - b)
  const colors: Record<number, string> = {}

  sorted.forEach((minutes, index) => {
    const rampIndex =
      sorted.length <= 1
        ? 0
        : Math.round((index / (sorted.length - 1)) * (COLOR_RAMP.length - 1))
    colors[minutes] = COLOR_RAMP[rampIndex]
  })

  return colors
}

function sameBands(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export default function App() {
  const [mode, setMode] = useState<TravelMode>('walk')
  const [activeBands, setActiveBands] = useState<number[]>(BAND_PRESETS[0].bands)
  const [origin, setOrigin] = useState({
    lat: DEFAULT_ORIGIN.lat,
    lon: DEFAULT_ORIGIN.lon,
  })
  const [placeName, setPlaceName] = useState(MACEDONIA_PRESETS[0].name)
  const [showXRay, setShowXRay] = useState(false)
  const [focus, setFocus] = useState<MapFocus | null>(null)

  const focusNonce = useRef(0)
  const startedRef = useRef(false)

  const { status, stage, result, bands, polygonizeMs, error, run } = useIsochrone()
  const busy = status === 'working'

  const compute = useCallback(
    (params: { lat: number; lon: number; mode: TravelMode; bands: number[] }) => {
      if (params.bands.length === 0) return
      run(
        {
          lat: params.lat,
          lon: params.lon,
          mode: params.mode,
          maxMinutes: Math.max(...params.bands),
        },
        params.bands,
      )
    },
    [run],
  )

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    run(
      { lat: DEFAULT_ORIGIN.lat, lon: DEFAULT_ORIGIN.lon, mode: 'walk', maxMinutes: 15 },
      BAND_PRESETS[0].bands,
    )
  }, [run])

  const flyTo = (lat: number, lon: number, zoom: number) => {
    focusNonce.current += 1
    setFocus({ lat, lon, zoom, nonce: focusNonce.current })
  }

  const jumpTo = (preset: (typeof MACEDONIA_PRESETS)[number]) => {
    setOrigin({ lat: preset.lat, lon: preset.lon })
    setPlaceName(preset.name)
    flyTo(preset.lat, preset.lon, 14)
    compute({ lat: preset.lat, lon: preset.lon, mode, bands: activeBands })
  }

  const handlePick = useCallback(
    (lat: number, lon: number) => {
      const next = { lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) }
      setOrigin(next)
      setPlaceName('Dropped pin')
      compute({ ...next, mode, bands: activeBands })
    },
    [activeBands, compute, mode],
  )

  const handleSearchSelect = (selection: SearchResult) => {
    const next = { lat: selection.lat, lon: selection.lon }
    setOrigin(next)
    setPlaceName(selection.name)
    flyTo(selection.lat, selection.lon, 13)
    compute({ ...next, mode, bands: activeBands })
  }

  const changeMode = (next: TravelMode) => {
    setMode(next)
    compute({ ...origin, mode: next, bands: activeBands })
  }

  const changePreset = (preset: (typeof BAND_PRESETS)[number]) => {
    setActiveBands(preset.bands)
    compute({ ...origin, mode, bands: preset.bands })
  }

  const toggleBand = (minutes: number) => {
    const next = activeBands.includes(minutes)
      ? activeBands.filter((value) => value !== minutes)
      : [...activeBands, minutes].sort((a, b) => a - b)

    if (next.length === 0) return
    setActiveBands(next)
    compute({ ...origin, mode, bands: next })
  }

  const roads = useMemo(
    () => (result ? traversedRoadNetworkToGeoJSON(result, result.mode) : null),
    [result],
  )
  const colors = useMemo(() => buildColorMap(activeBands), [activeBands])

  const maxMinutes = Math.max(...activeBands)
  const maxBand = bands?.features.find(
    (feature) => feature.properties.minutes === maxMinutes,
  )
  const reachableArea = maxBand?.properties.areaKm2 ?? null

  const activePreset = BAND_PRESETS.find((preset) => sameBands(preset.bands, activeBands))

  const downloadIsochrones = () => {
    if (!bands) return
    downloadGeoJSON(
      isochroneContoursToGeoJSON(bands),
      `isochrones-${mode}-${maxMinutes}min.geojson`,
      2,
    )
  }

  const downloadRoadGraph = () => {
    if (!result) return
    downloadGeoJSON(
      traversedRoadNetworkToGeoJSON(result, result.mode),
      `road-graph-${mode}.geojson`,
      2,
    )
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#08080a] text-zinc-100">
      <header className="z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/10 bg-zinc-950/95 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-400/15 text-sm text-emerald-300">
            ◈
          </span>
          <div>
            <p className="text-sm font-semibold leading-tight tracking-tight">
              isochrone-engine
            </p>
            <p className="text-[10px] leading-tight text-zinc-500">
              OpenStreetMap reachability · North Macedonia &amp; beyond
            </p>
          </div>
        </div>

        <nav
          aria-label="Macedonia quick jump"
          className="order-3 -mx-1 flex w-full gap-1 overflow-x-auto px-1 pb-0.5 md:order-2 md:mx-0 md:w-auto md:flex-1 md:pb-0"
        >
          {MACEDONIA_PRESETS.map((preset) => {
            const active = placeName === preset.name
            return (
              <button
                key={preset.name}
                type="button"
                onClick={() => jumpTo(preset)}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'border-emerald-400/70 bg-emerald-400/10 text-emerald-200'
                    : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {preset.name}
              </button>
            )
          })}
        </nav>

        <div className="order-2 ml-auto md:order-3">
          <LocationSearch
            biasLat={origin.lat}
            biasLon={origin.lon}
            onSelect={handleSearchSelect}
          />
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <IsochroneMap
          origin={origin}
          bands={bands}
          roads={roads}
          colors={colors}
          showXRay={showXRay}
          xrayMaxSeconds={result?.maxSeconds ?? 600}
          focus={focus}
          onPick={handlePick}
        />

        <div className="pointer-events-none absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
          <span
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              status === 'error'
                ? 'border-red-500/30 bg-red-500/10 text-red-200'
                : busy
                  ? 'border-amber-400/30 bg-amber-400/10 text-amber-200'
                  : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
            }`}
          >
            {status === 'error' ? 'error' : busy ? 'computing' : 'ready'}
          </span>
          {busy && stage && (
            <span className="rounded-full border border-white/10 bg-zinc-950/85 px-2.5 py-1 text-[11px] text-zinc-300">
              {stage}
            </span>
          )}
        </div>

        <aside className="absolute inset-x-3 bottom-3 z-10 flex max-h-[54vh] flex-col overflow-y-auto rounded-2xl border border-white/10 bg-zinc-950/85 p-4 shadow-2xl backdrop-blur-md md:inset-x-auto md:left-3 md:top-3 md:max-h-none md:w-[332px]">
          <div className="mb-3">
            <p className="text-[11px] uppercase tracking-wider text-zinc-500">Origin</p>
            <p className="truncate text-sm font-medium text-zinc-100">{placeName}</p>
            <p className="font-mono text-[11px] text-zinc-500">
              {origin.lat.toFixed(4)}, {origin.lon.toFixed(4)}
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-zinc-600">
              Click the map or drag the pin to recompute.
            </p>
          </div>

          <Section title="Travel mode">
            <div className="grid grid-cols-3 gap-2">
              {TRAVEL_MODES.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  onClick={() => changeMode(candidate)}
                  className={`rounded-lg border px-2 py-2 text-xs font-semibold transition ${
                    mode === candidate
                      ? 'border-emerald-400/70 bg-emerald-400/10 text-emerald-200'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {MODE_LABELS[candidate]}
                </button>
              ))}
            </div>
          </Section>

          <Section title="Time intervals">
            <div className="mb-2 grid grid-cols-2 gap-2">
              {BAND_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => changePreset(preset)}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                    activePreset?.id === preset.id
                      ? 'border-teal-300/70 bg-teal-300/10 text-teal-100'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeBands.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  onClick={() => toggleBand(minutes)}
                  className="flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-zinc-700"
                  aria-pressed="true"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: colors[minutes] }}
                  />
                  {minutes} min
                  <span className="text-zinc-600">×</span>
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] text-zinc-600">
              Toggle a band off to shrink the budget; the outer band is the cumulative
              reachable area.
            </p>
          </Section>

          <Section title="Layers">
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2">
              <span className="text-xs text-zinc-300">Graph X-Ray</span>
              <input
                type="checkbox"
                checked={showXRay}
                onChange={(event) => setShowXRay(event.target.checked)}
                className="h-4 w-4 accent-emerald-400"
              />
            </label>
            <p className="mt-1.5 text-[10px] text-zinc-600">
              Dijkstra road edges coloured by arrival time (cyan → coral).
            </p>
          </Section>

          {error && (
            <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-[11px] leading-relaxed text-red-200">
              {error}
            </div>
          )}

          <Section title="Telemetry">
            <div className="grid grid-cols-2 gap-2">
              <Metric
                label="Reachable area"
                value={reachableArea === null ? '—' : `${reachableArea.toFixed(2)} km²`}
              />
              <Metric
                label="Road nodes"
                value={result ? numberFormat.format(result.stats.graphNodes) : '—'}
              />
              <Metric
                label="Overpass"
                value={result ? (result.cached ? 'Cached' : 'Live') : '—'}
                accent={result ? (result.cached ? 'teal' : 'amber') : undefined}
              />
              <Metric
                label="Dijkstra"
                value={result ? `${result.stats.searchMs} ms` : '—'}
              />
              <Metric
                label="Polygonize"
                value={polygonizeMs === null ? '—' : `${polygonizeMs} ms`}
              />
              <Metric
                label="Total"
                value={
                  result && polygonizeMs !== null
                    ? `${result.stats.searchMs + polygonizeMs} ms`
                    : '—'
                }
              />
            </div>
            {result && (
              <p className="mt-2 font-mono text-[10px] leading-relaxed text-zinc-600">
                {numberFormat.format(result.stats.nodeCount)} reached ·{' '}
                {numberFormat.format(result.stats.edgeCount)} segments · bbox{' '}
                {result.bbox.south},{result.bbox.west} → {result.bbox.north},{result.bbox.east}
              </p>
            )}
          </Section>

          <Section title="Legend">
            <ul className="space-y-1">
              {[...activeBands].sort((a, b) => b - a).map((minutes) => {
                const feature = bands?.features.find(
                  (candidate) => candidate.properties.minutes === minutes,
                )
                return (
                  <li key={minutes} className="flex items-center gap-2 text-[11px]">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-sm ring-1 ring-white/20"
                      style={{ backgroundColor: colors[minutes] }}
                    />
                    <span className="flex-1 text-zinc-400">{minutes} min</span>
                    <span className="font-mono text-zinc-500">
                      {feature ? `${feature.properties.areaKm2.toFixed(2)} km²` : '—'}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Section>

          <div className="mt-2 space-y-2">
            <button
              type="button"
              onClick={downloadIsochrones}
              disabled={!bands}
              className="w-full rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Download Isochrone GeoJSON
            </button>
            <button
              type="button"
              onClick={downloadRoadGraph}
              disabled={!result}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-600 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Download Road Graph GeoJSON
            </button>
          </div>
        </aside>
      </main>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-4">
      <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Metric({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: 'teal' | 'amber'
}) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-2.5 py-2">
      <p className="text-[10px] uppercase tracking-wider text-zinc-600">{label}</p>
      <p
        className={`mt-0.5 truncate font-mono text-xs ${
          accent === 'teal'
            ? 'text-teal-200'
            : accent === 'amber'
              ? 'text-amber-200'
              : 'text-zinc-100'
        }`}
      >
        {value}
      </p>
    </div>
  )
}
