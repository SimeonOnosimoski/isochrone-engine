# isochrone-engine

Travel-time reachability ("isochrone") engine for OpenStreetMap data, built to run
inside a Web Worker so the React UI never freezes.

Given a coordinate, a travel mode and a time budget, the engine fetches the local
road network from Overpass, builds a time-weighted graph, and runs a binary-heap
Dijkstra search that returns every reachable node with its exact travel time plus
the traversed road segments tagged by arrival time.

## Stack

Vite · React 19 · TypeScript · Tailwind CSS v4 · MapLibre GL JS · Vitest

## Commands

```bash
npm install
npm run dev        # dev server
npm run build      # typecheck + production build
npm test           # Vitest (engine tests, synthetic grid graph)
```

## Engine layout (`src/engine/`)

| File | Role |
| --- | --- |
| `overpass.ts` | Radius derivation (capped at 15 km), Overpass QL builder, mirror fallback (`overpass-api.de` → `maps.mail.ru` → `kumi`), one retry pass, 2×2 tiling when every mirror refuses the full bbox, IndexedDB-backed mode-aware bbox cache |
| `cache.ts` | IndexedDB store keyed by travel mode + quantised bbox (2 decimal places) |
| `profiles.ts` | `walk` / `bike` / `drive` speed tables, surface penalties, access + one-way rules |
| `graph.ts` | OSM ways → compact CSR adjacency list (`offsets`/`targets`/`seconds`), nearest-node snapping |
| `heap.ts` | Allocation-light binary min-heap (lazy deletion) |
| `dijkstra.ts` | Time-limited Dijkstra; returns reached nodes and shortest-path-tree edges |
| `polygonize.ts` | Rasterises reached edges with a distance-decay buffer, extracts bands with marching squares, smooths/simplifies and nests rings into `MultiPolygon` features |
| `export.ts` | RFC 7946 export helpers: contour + road-network `.geojson`, download and clipboard |
| `geojson.ts` | Local RFC 7946 type definitions (no dependency) |
| `isochrone.ts` | Pipeline orchestrator used by the worker |
| `worker.ts` | Worker entry point and message loop |
| `client.ts` | Promise wrapper around the worker for the UI |

## How it works

1. **Radius.** `averageSpeedKmh × minutes × 1.2`, clamped to `[300 m, 15 km]`.
2. **Bounding box.** Expanded outward and quantised to 2 decimals (~1.1 km grid), so
   repeated clicks in the same city and travel mode hit the same cache entry and
   skip Overpass.
3. **Ingestion.** Overpass QL restricts `highway` classes to the ones the profile can
   use; nodes referenced by those ways come back in the same payload.
4. **Weights.** `seconds = haversine(a, b) / (kmh / 3.6)`.
5. **Search.** Binary min-heap Dijkstra from the nearest graph node; stops as soon as
   the cheapest frontier entry exceeds `maxMinutes × 60`. Unreachable and
   over-budget nodes are omitted.

## Isochrone polygons

`polygonizeIsochrone({ result, mode, bands })` turns a Dijkstra result into one
`MultiPolygon` feature per band, ordered largest → smallest, with properties
`{ minutes, mode, areaKm2, nodeCount }`.

- No convex hull: reached edges are stamped into a 50–100 m grid with a
  per-mode buffer (walk 180 m, bike 150 m, drive 120 m) and a quadratic
distance-decay penalty. Each cell stores the **minimum** travel time.
- Marching squares extracts each level set. Cells no accessible street touches
  (lakes, ridges, fenced blocks) stay empty and become holes, so contours bend
  around barriers instead of bridging them.
- Rings are Chaikin-smoothed (2 passes) and Douglas–Peucker-simplified
  (0.35 × cell), then nested into exterior rings (CCW) and holes (CW).
- Bands overlap by design (each is the cumulative reachable area); the
  largest-first ordering lets renderers paint tight bands on top.

`export.ts` provides `isochroneContoursToGeoJSON`, `traversedRoadNetworkToGeoJSON`,
`downloadGeoJSON` and `copyGeoJSONToClipboard`.

## Frontend

The app is a MapLibre map on the free CARTO Dark Matter vector basemap (no key):

- **North Macedonia quick-jump bar**: Skopje (Centar), Ohrid (Old Town), Bitola
  (Širok Sokak), Gostivar, Tetovo, Štip and Mavrovo, plus a Photon
  (`photon.komoot.io`) search box for any place worldwide.
- **Live recompute**: click anywhere on the map or drag the origin pin; the
  worker reruns the whole pipeline.
- **Layers**: toggleable 5/10/15 or 10/20/30 minute bands (emerald → teal → amber
  → coral, 35% fill, 2px borders) and a **Graph X-Ray** layer showing the
  Dijkstra edges coloured by arrival time.
- **Telemetry**: reachable area (km²), road nodes, Overpass `Live`/`Cached`,
  and Dijkstra / polygonize timings.
- **Export**: `Download Isochrone GeoJSON` and `Download Road Graph GeoJSON`
  use the RFC 7946 helpers in `src/engine/export.ts`.

## Notes

- Speeds are tuned for Balkan/European networks: `unclassified` 40 km/h,
  `track` 15 km/h for cars, `steps` 2 km/h on foot, plus gravel/unpaved/dirt penalties.
- `walk` ignores one-way tags; `bike` and `drive` respect them, with
  `oneway:bicycle=no` handling contraflow cycling.
- `motorway` and `trunk` are excluded from walking and cycling.
- The UI renders the contour polygons and the optional Graph X-Ray road layer on the
  MapLibre basemap; both layers come straight from the worker payload.
