import { useEffect, useRef, useState } from 'react'

export interface SearchResult {
  id: string
  label: string
  name: string
  lat: number
  lon: number
}

interface PhotonFeature {
  geometry?: { coordinates?: unknown }
  properties?: Record<string, unknown>
}

interface PhotonResponse {
  features?: PhotonFeature[]
}

interface NominatimPlace {
  lat?: string
  lon?: string
  name?: string
  display_name?: string
}

const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/'
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search'
const MIN_QUERY_LENGTH = 2

/** A hanging provider must not block the fallback provider. */
const PHOTON_TIMEOUT_MS = 6_000
const NOMINATIM_TIMEOUT_MS = 12_000

function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)])
}

function readString(
  properties: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = properties[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function toSearchResult(feature: PhotonFeature): SearchResult | null {
  const coordinates = feature.geometry?.coordinates
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null

  const lon = Number(coordinates[0])
  const lat = Number(coordinates[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null

  const properties = feature.properties ?? {}
  const name = readString(properties, 'name') ?? readString(properties, 'street') ?? 'Unnamed place'
  const street = [readString(properties, 'street'), readString(properties, 'housenumber')]
    .filter(Boolean)
    .join(' ')

  const parts: string[] = []
  for (const part of [
    name,
    street,
    readString(properties, 'city'),
    readString(properties, 'district'),
    readString(properties, 'county'),
    readString(properties, 'state'),
    readString(properties, 'country'),
  ]) {
    if (part && !parts.includes(part)) parts.push(part)
  }

  return {
    id: `${lat.toFixed(5)}:${lon.toFixed(5)}:${name}`,
    label: parts.join(', '),
    name,
    lat,
    lon,
  }
}

function toNominatimResult(place: NominatimPlace): SearchResult | null {
  const lat = Number(place.lat)
  const lon = Number(place.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null

  const display = place.display_name?.trim()
  const name = place.name?.trim() || display?.split(',')[0]?.trim() || 'Unnamed place'

  return {
    id: `${lat.toFixed(5)}:${lon.toFixed(5)}:${name}`,
    label: display || name,
    name,
    lat,
    lon,
  }
}

/** Photon geocoder (biased towards the current origin). */
async function searchPhoton(
  term: string,
  biasLat: number,
  biasLon: number,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const params = new URLSearchParams({
    q: term,
    limit: '6',
    lang: 'en',
    lat: String(biasLat),
    lon: String(biasLon),
  })

  const response = await fetch(`${PHOTON_ENDPOINT}?${params.toString()}`, {
    signal: withTimeout(signal, PHOTON_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Photon HTTP ${response.status}`)

  const payload = (await response.json()) as PhotonResponse
  return (payload.features ?? [])
    .map(toSearchResult)
    .filter((result): result is SearchResult => result !== null)
}

/** Fallback geocoder: Photon has no uptime guarantee and is often unreachable. */
async function searchNominatim(term: string, signal: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({
    q: term,
    format: 'jsonv2',
    addressdetails: '1',
    limit: '6',
    'accept-language': 'en',
  })

  const response = await fetch(`${NOMINATIM_ENDPOINT}?${params.toString()}`, {
    signal: withTimeout(signal, NOMINATIM_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Nominatim HTTP ${response.status}`)

  const places = (await response.json()) as NominatimPlace[]
  return places
    .map(toNominatimResult)
    .filter((result): result is SearchResult => result !== null)
}

interface LocationSearchProps {
  biasLat: number
  biasLon: number
  onSelect: (result: SearchResult) => void
}

export function LocationSearch({ biasLat, biasLon, onSelect }: LocationSearchProps) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const blurTimer = useRef<number | null>(null)
  const skipNextSearchRef = useRef(false)
  const biasRef = useRef({ lat: biasLat, lon: biasLon })

  useEffect(() => {
    biasRef.current = { lat: biasLat, lon: biasLon }
  }, [biasLat, biasLon])

  useEffect(() => {
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false
      return
    }

    const trimmed = query.trim()
    if (trimmed.length < MIN_QUERY_LENGTH) return

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      setError(null)

      try {
        const { lat, lon } = biasRef.current
        let parsed: SearchResult[]
        try {
          parsed = await searchPhoton(trimmed, lat, lon, controller.signal)
        } catch (photonError) {
          if (controller.signal.aborted) return
          parsed = await searchNominatim(trimmed, controller.signal)
          if (parsed.length === 0) throw photonError
        }

        setResults(parsed)
        setOpen(true)
      } catch (caught) {
        if (controller.signal.aborted) return
        setError(caught instanceof Error ? caught.message : 'Search failed')
        setResults([])
        setOpen(true)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 320)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [query])

  useEffect(() => {
    return () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current)
    }
  }, [])

  // Derived rather than stored, so clearing the query needs no setState in an
  // effect: stale results are simply not rendered.
  const searchable = query.trim().length >= MIN_QUERY_LENGTH
  const visibleResults = searchable ? results : []
  const visibleError = searchable ? error : null
  const visibleLoading = searchable && loading

  const choose = (result: SearchResult) => {
    skipNextSearchRef.current = true
    setQuery(result.name)
    setResults([])
    setOpen(false)
    onSelect(result)
  }

  return (
    <div className="relative w-full md:w-72">
      <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3 py-1.5 focus-within:border-emerald-400/60">
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          className="h-4 w-4 shrink-0 text-zinc-500"
        >
          <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13.5 13.5 17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (searchable && (results.length > 0 || error)) setOpen(true)
          }}
          onBlur={() => {
            blurTimer.current = window.setTimeout(() => setOpen(false), 150)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && results[0]) choose(results[0])
            if (event.key === 'Escape') setOpen(false)
          }}
          placeholder="Search any place worldwide…"
          aria-label="Search for a place"
          className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
        />
        {visibleLoading && (
          <span className="h-3 w-3 shrink-0 animate-spin rounded-full border border-zinc-600 border-t-emerald-300" />
        )}
      </div>

      {open && (visibleResults.length > 0 || visibleError || (!visibleLoading && searchable)) && (
        <ul className="absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950/95 py-1 shadow-2xl backdrop-blur">
          {visibleError && <li className="px-3 py-2 text-xs text-red-300">{visibleError}</li>}
          {!visibleError && visibleResults.length === 0 && !visibleLoading && (
            <li className="px-3 py-2 text-xs text-zinc-500">No matching places.</li>
          )}
          {visibleResults.map((result) => (
            <li key={result.id}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(result)}
                className="block w-full px-3 py-2 text-left text-xs leading-snug text-zinc-300 transition hover:bg-emerald-400/10 hover:text-emerald-100"
              >
                <span className="block font-medium text-zinc-100">{result.name}</span>
                <span className="block truncate text-[11px] text-zinc-500">{result.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
